import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import { ToastViewport } from "@/components/ui/toast";
import LiteraturePage from "./LiteraturePage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface Paper {
  id: string;
  title: string;
  year: number | null;
  venue: string;
  doi: string | null;
  abstract?: string;
  purpose: string;
  source_db: string;
  symlink_path: string | null;
  oa_pdf_url?: string | null;
  is_retracted: boolean;
}

const paper = (id: string, title: string, overrides: Partial<Paper> = {}): Paper => ({
  id,
  title,
  year: 2021,
  venue: "Gait Journal",
  doi: null,
  purpose: "background",
  source_db: "openalex",
  symlink_path: null,
  is_retracted: false,
  ...overrides,
});

const missing = (id: string, title: string, status = "queued") => ({
  id,
  title,
  doi: `10.1/${id}`,
  publisher_url: `https://publisher.example/${id}`,
  status,
  priority: 2,
});

interface Setup {
  papers?: Paper[];
  queue?: Array<ReturnType<typeof missing>>;
  found?: unknown;
  matched?: string | null;
  papersFail?: boolean;
}

function renderPage({ papers = [], queue = [], found, matched = null, papersFail }: Setup = {}) {
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1/studio", "");
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const body =
        init?.body instanceof FormData
          ? Object.fromEntries(init.body.entries())
          : init?.body
            ? JSON.parse(String(init.body))
            : null;
      sent.push({ url, method, body });
      if (url === "/literature/search") return jsonResponse(found);
      if (url.endsWith("/upload")) return jsonResponse({ paper_id: "new", resolved_queue_id: matched });
      if (url.endsWith("/import-bib")) return jsonResponse({ imported_count: 2 });
      if (url.includes("/next-batch")) return jsonResponse({ batch: queue });
      const patched = papers.find((p) => url === `/projects/demo/papers/${p.id}`);
      if (patched && method === "PATCH") Object.assign(patched, body);
      if (patched && method === "DELETE") papers.splice(papers.indexOf(patched), 1);
      return jsonResponse({});
    }
    asked.push(url);
    if (url.startsWith("/projects/demo/papers")) {
      if (papersFail) return jsonResponse({ error: { code: "BROKEN", message: "Disk full" } }, 500);
      const q = new URLSearchParams(url.split("?")[1]).get("q")?.toLowerCase();
      return jsonResponse({
        papers: papers.filter((p) => !q || p.title.toLowerCase().includes(q)).map((p) => ({ ...p })),
      });
    }
    if (url === "/projects/demo/paywall-queue") return jsonResponse({ items: queue });
    if (url === "/projects/demo") return jsonResponse({ project: { root_path: "/tmp/demo" } });
    return jsonResponse({});
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/projects/demo/literature"]}>
        <Routes>
          <Route path="/projects/:slug/literature" element={<LiteraturePage />} />
        </Routes>
      </MemoryRouter>
      <AskViewport />
      <ToastViewport />
    </QueryClientProvider>
  );
  return { sent, asked };
}

const rows = (name: string) =>
  within(screen.getByRole("list", { name })).getAllByRole("listitem");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Literature page", () => {
  it("shows little when there is nothing yet", async () => {
    renderPage();
    expect(await screen.findByText("No papers saved yet.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Literature" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Missing PDFs" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Search titles and PDFs")).not.toBeInTheDocument();
    expect(screen.queryByText("By year")).not.toBeInTheDocument();
  });

  it("asks for all papers, not only the first 200", async () => {
    const { asked } = renderPage({ papers: [paper("a", "Stride study")] });
    await screen.findByText("Stride study");
    expect(asked).toContain("/projects/demo/papers?limit=5000");
  });

  it("says when the papers did not load", async () => {
    renderPage({ papersFail: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the papers. Disk full");
    expect(screen.queryByText("No papers saved yet.")).not.toBeInTheDocument();
  });
});

describe("Finding papers", () => {
  const FOUND = {
    errors: [{ source: "crossref", error: "timeout" }],
    papers: [
      { title: "Stride study", year: 2021, venue: "Gait Journal", doi: "10.1/A", is_oa: true },
      { title: "Closed cohort", year: 2019, venue: "Neuro", doi: "10.1/b", is_oa: false, publisher_url: "https://publisher.example/b" },
    ],
  };

  it("lists what was found, and what is saved already", async () => {
    const { sent } = renderPage({ papers: [paper("a", "Stride Study", { doi: "10.1/a" })], found: FOUND });
    await screen.findByText("Stride Study");
    expect(screen.getByRole("button", { name: "Search" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Find papers"), { target: { value: "gait" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("2 papers found")).toBeInTheDocument();
    expect(screen.getByText("No answer from Crossref.")).toBeInTheDocument();
    const [known, closed] = rows("Found papers");
    expect(within(known).getByText("Saved")).toBeInTheDocument();
    expect(within(known).queryByRole("button", { name: /^Save/ })).not.toBeInTheDocument();
    expect(closed).toHaveTextContent("Behind a paywall");

    fireEvent.click(within(closed).getByRole("button", { name: "Save Closed cohort" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({
      url: "/projects/demo/papers",
      body: { title: "Closed cohort", doi: "10.1/b", purpose: "core-cited" },
    });
    fireEvent.click(within(closed).getByRole("button", { name: "Add to missing PDFs" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]).toMatchObject({
      url: "/projects/demo/paywall-queue",
      body: { items: [{ title: "Closed cohort", publisher_url: "https://publisher.example/b" }] },
    });

    fireEvent.click(screen.getByRole("button", { name: "Close the results" }));
    expect(screen.queryByText("2 papers found")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Find papers")).toHaveFocus();
  });

  it("says when nothing was found", async () => {
    renderPage({ found: { errors: [], papers: [] } });
    fireEvent.change(screen.getByLabelText("Find papers"), { target: { value: "xyz" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Nothing found. Try other words.")).toBeInTheDocument();
  });

  it("shows ten results at first", async () => {
    renderPage({
      found: { papers: Array.from({ length: 13 }, (_, n) => ({ title: `Hit ${n}`, is_oa: true })) },
    });
    fireEvent.change(screen.getByLabelText("Find papers"), { target: { value: "hit" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("13 papers found");
    expect(rows("Found papers")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
    expect(rows("Found papers")).toHaveLength(13);
  });
});

describe("Missing PDFs", () => {
  it("adds a PDF to the paper it belongs to", async () => {
    const { sent } = renderPage({
      queue: [missing("q1", "Closed cohort"), missing("q2", "Old trial", "resolved")],
      matched: "q1",
    });
    await screen.findByRole("heading", { name: "Missing PDFs" });
    expect(rows("Missing PDFs")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Closed cohort" })).toHaveAttribute(
      "href",
      "https://publisher.example/q1"
    );
    expect(screen.getByText("Old trial").closest("details")).not.toHaveAttribute("open");
    const file = new File(["%PDF"], "download.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Add the PDF of Closed cohort"), { target: { files: [file] } });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].url).toBe("/projects/demo/paywall-queue/upload");
    expect(sent[0].body).toMatchObject({ queue_id: "q1" });
    expect(await screen.findByText("PDF added")).toBeInTheDocument();
  });

  it("opens the publisher pages and says how many", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderPage({ queue: [missing("q1", "Closed cohort"), missing("q2", "Second", "opened")] });
    fireEvent.click(await screen.findByRole("button", { name: "Open 1 publisher page" }));
    await waitFor(() => expect(open).toHaveBeenCalled());
  });

  it("lets go of a paper nobody needs", async () => {
    const { sent } = renderPage({ queue: [missing("q1", "Closed cohort")] });
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Closed cohort" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "I do not need it" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      url: "/projects/demo/paywall-queue/q1",
      method: "PATCH",
      body: { status: "skipped" },
    });
  });
});

describe("Saved papers", () => {
  it("shows one plain row for each paper", async () => {
    renderPage({
      papers: [
        paper("a", "Stride study", { purpose: "core-cited", abstract: "We walked.", symlink_path: "literature/pdfs/a.pdf" }),
        paper("b", "Bad study", { is_retracted: true }),
      ],
    });
    await screen.findByText("Bad study");
    const [first, second] = rows("Saved papers");
    expect(first).toHaveTextContent(/Stride study.*Gait Journal.*2021.*Key paper/);
    expect(within(first).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(first).getByRole("link", { name: "Open PDF" })).toHaveAttribute(
      "href",
      "/projects/demo/files?path=literature%2Fpdfs%2Fa.pdf"
    );
    fireEvent.click(within(first).getByRole("button", { name: "Stride study" }));
    expect(within(first).getByText("We walked.")).toBeInTheDocument();
    expect(within(second).getByText("Retracted")).toBeInTheDocument();
    expect(within(second).queryByRole("button", { name: "Bad study" })).not.toBeInTheDocument();
  });

  it("changes what a paper is for, and removes it only after a question", async () => {
    const { sent } = renderPage({ papers: [paper("a", "Stride study")] });
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Stride study" }));
    expect(screen.queryByRole("menuitem", { name: "Mark as background" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark as key paper" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ purpose: "core-cited" });
    fireEvent.click(screen.getByRole("button", { name: "Actions for Stride study" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove from the project" }));
    const question = await screen.findByRole("alertdialog");
    expect(sent).toHaveLength(1);
    fireEvent.click(within(question).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].method).toBe("DELETE");
    expect(await screen.findByText("No papers saved yet.")).toBeInTheDocument();
  });

  it("searches and filters only a long list, ten rows at a time", async () => {
    const { asked } = renderPage({
      papers: Array.from({ length: 12 }, (_, n) =>
        paper(`p${n}`, `Paper ${n}`, { purpose: n < 2 ? "core-cited" : "background", year: 2010 + n })
      ),
    });
    await screen.findByText("Paper 0");
    expect(rows("Saved papers")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
    expect(rows("Saved papers")).toHaveLength(12);
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "core-cited" } });
    expect(rows("Saved papers")).toHaveLength(2);
    expect(screen.getByRole("option", { name: "Key papers (2)" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search titles and PDFs"), { target: { value: "paper 1" } });
    await waitFor(() => expect(rows("Saved papers")).toHaveLength(1));
    expect(asked.some((url) => url.includes("q=paper+1") && url.includes("limit=5000"))).toBe(true);
    fireEvent.change(screen.getByLabelText("Search titles and PDFs"), { target: { value: "zebra" } });
    expect(await screen.findByText("No papers match.")).toBeInTheDocument();
    expect(screen.getByText("By year").closest("details")).not.toHaveAttribute("open");
  });

  it("tells when an added PDF belongs to no missing paper", async () => {
    const { sent } = renderPage({ papers: [paper("a", "Stride study")] });
    await screen.findByText("Stride study");
    const file = new File(["%PDF"], "scan.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Add PDFs"), { target: { files: [file] } });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(await screen.findByText(/scan\.pdf was saved as a new paper/)).toBeInTheDocument();
  });

  it("takes over a pasted reference list", async () => {
    const { sent } = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "More for papers" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Paste a reference list" }));
    const form = screen.getByRole("form", { name: "Paste a reference list" });
    fireEvent.change(within(form).getByLabelText("BibTeX or RIS"), { target: { value: "@article{x}" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add papers" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ raw_text: "@article{x}", purpose: "background" });
    expect(await screen.findByText("Added 2 papers")).toBeInTheDocument();
    await waitFor(() => expect(form).not.toBeInTheDocument());
  });
});

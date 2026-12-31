import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import { ToastViewport } from "@/components/ui/toast";
import SubmissionPage from "./SubmissionPage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const journal = (id: string, name: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name,
  short_name: name.slice(0, 6),
  publisher: "Wiley",
  domain_pack: "biomedical-engineering",
  formats: ["latex", "docx"],
  abstract_max_words: 250,
  checklists: ["strobe"],
  official_url: `https://journal.example/${id}`,
  is_custom: false,
  ...overrides,
});

const JOURNALS = [
  journal("ann", "Annals of Neurology"),
  journal("mine", "House Journal", { is_custom: true, official_url: "" }),
];

const checklist = (id: string, title: string, notes: string[] = ["", ""]) => ({
  id,
  title,
  items: notes.map((note, n) => ({
    id: `${id}_${n}`,
    label: `${title} item ${n + 1}`,
    checked: false,
    note,
  })),
  completed_count: 0,
  total_count: notes.length,
});

const CLEAN = { passed: true, findings: [] };
const AUDIT = {
  all_passed: false,
  auditors: {
    citation_verifier: { passed: true, checked_count: 12, findings: [] },
    numeric_diff: {
      passed: false,
      findings: [
        {
          severity: "high",
          kind: "numeric_mismatch",
          file: "manuscript/main.tex",
          line: 14,
          detail: "Reported 0.84 != source 0.48.",
          finding_hash: "h1",
        },
      ],
    },
    integrity_auditor: { ...CLEAN, waived_findings: [{ detail: "Known row drop", finding_hash: "h9" }] },
    phi_scanner: {
      passed: false,
      findings: [{ severity: "high", kind: "text_ssn", detail: "Matched a number.", finding_hash: "h2" }],
    },
    style_lint: CLEAN,
    dual_consistency: CLEAN,
  },
};

interface Setup {
  target?: string | null;
  journals?: unknown[];
  checklists?: unknown[];
  bundles?: unknown[];
  templates?: unknown[];
  packets?: unknown[];
  exportFails?: { status: number; code: string; message: string };
  pdf?: unknown;
}

function renderPage(setup: Setup = {}) {
  let target = setup.target ?? null;
  const checklists = (setup.checklists ?? [checklist("arrive", "ARRIVE"), checklist("strobe", "STROBE")]) as Array<
    ReturnType<typeof checklist>
  >;
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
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
      if (url.endsWith("/journal")) target = body.journal_id;
      if (url.endsWith("/auditors/run")) return jsonResponse(AUDIT);
      if (url.endsWith("/compile-pdf")) return jsonResponse(setup.pdf);
      if (url.endsWith("/export-bundle"))
        return setup.exportFails
          ? jsonResponse({ error: setup.exportFails }, setup.exportFails.status)
          : jsonResponse({ rel_path: "submission/a.zip", included_files: 9, download_url: "/a.zip" });
      const item = checklists.flatMap((c) => c.items).find((i) => url.endsWith(`/${i.id}`));
      if (item) Object.assign(item, body);
      return jsonResponse({});
    }
    if (url.startsWith("/journals")) return jsonResponse({ journals: setup.journals ?? JOURNALS });
    if (url === "/projects/demo/checklists")
      return jsonResponse({
        checklists: checklists.map((c) => ({
          ...c,
          items: c.items.map((i) => ({ ...i })),
          completed_count: c.items.filter((i) => i.checked).length,
        })),
        completed_count: 0,
        total_count: 4,
        target_journal_id: target,
        reporting_standard: target ? "strobe" : null,
      });
    if (url.endsWith("/submission/bundles")) return jsonResponse({ bundles: setup.bundles ?? [] });
    if (url.endsWith("/templates")) return jsonResponse({ templates: setup.templates ?? [] });
    if (url.endsWith("/reviews")) return jsonResponse({ packets: setup.packets ?? [] });
    if (url.endsWith("/ai-twin"))
      return jsonResponse({
        manifest: {},
        manifest_chars: 2686,
        manifest_tokens_est: 672,
        budget_chars: 6500,
        claims_count: 0,
        repro_recipe: { step_count: 0, steps: [] },
        signing_key_fingerprint: "306dbace",
      });
    if (url === "/projects/demo")
      return jsonResponse({ project: { slug: "demo", domain_pack: "biomedical-engineering" } });
    if (url === "/domain-packs") return jsonResponse({ domain_packs: [] });
    return jsonResponse({});
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/projects/demo/submission"]}>
        <Routes>
          <Route path="/projects/:slug/submission" element={<SubmissionPage />} />
        </Routes>
      </MemoryRouter>
      <AskViewport />
      <ToastViewport />
    </QueryClientProvider>
  );
  return sent;
}

const region = (name: string) => screen.getByRole("region", { name });
const rows = (name: string) =>
  within(screen.getByRole("list", { name })).getAllByRole("listitem");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Submission page", () => {
  it("goes through the steps in order and folds the technical part away", async () => {
    renderPage();
    await screen.findByText("Annals of Neurology");
    expect(screen.getByRole("heading", { level: 1, name: "Submission" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Journal",
      "Checklists",
      "Checks",
      "Practice reviews",
      "ZIP file for the journal",
    ]);
    expect(screen.getByText("For AI tools").closest("details")).not.toHaveAttribute("open");
  });
});

describe("Journal", () => {
  it("chooses one, then shows only that one", async () => {
    const sent = renderPage();
    await screen.findByText("Annals of Neurology");
    expect(rows("Journals")).toHaveLength(2);
    expect(rows("Journals")[0]).toHaveTextContent(/Annals of Neurology.*Wiley.*LaTeX or Word.*Abstract up to 250 words/);
    fireEvent.click(screen.getByRole("button", { name: "Choose Annals of Neurology" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Journals" })).not.toBeInTheDocument());
    expect(sent[0]).toEqual({
      url: "/projects/demo/journal",
      method: "POST",
      body: { journal_id: "ann", reporting_standard: "strobe" },
    });
    const part = region("Journal");
    expect(within(part).getByText("Annals of Neurology")).toBeInTheDocument();
    expect(within(part).getByRole("link", { name: "Author guidelines" })).toHaveAttribute(
      "href",
      "https://journal.example/ann"
    );
    fireEvent.click(within(part).getByRole("button", { name: "Choose another" }));
    expect(rows("Journals")).toHaveLength(2);
    expect(rows("Journals")[0]).toHaveTextContent("Chosen");
    fireEvent.click(within(part).getByRole("button", { name: "Keep this one" }));
    expect(within(part).getByRole("button", { name: "Choose another" })).toHaveFocus();
  });

  it("still names a chosen journal that is not in the list", async () => {
    renderPage({ target: "far_away_journal" });
    expect(await within(await screen.findByRole("region", { name: "Journal" })).findByText("far away journal")).toBeInTheDocument();
  });

  it("deletes only journals that you added yourself", async () => {
    const sent = renderPage();
    await screen.findByText("House Journal");
    expect(screen.queryByRole("button", { name: "Actions for Annals of Neurology" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Actions for House Journal" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: "/journals/mine", method: "DELETE" });
  });

  it("adds a journal", async () => {
    const sent = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add a journal" }));
    const form = screen.getByRole("form", { name: "Add a journal" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "New Journal" } });
    fireEvent.change(within(form).getByLabelText("Author guidelines"), { target: { value: "https://x.example" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      url: "/journals",
      body: { name: "New Journal", publisher: "", abstract_max_words: 250, author_guidelines_url: "https://x.example" },
    });
  });

  it("puts a template that is still missing in plain sight", async () => {
    const sent = renderPage({
      templates: [
        { id: "t1", journal_name: "Annals of Neurology", official_url: "https://t.example", status: "queued" },
        { id: "t2", journal_name: "Other Journal", official_url: "", status: "uploaded" },
      ],
    });
    const list = await screen.findByRole("list", { name: "Templates" });
    const [open, done] = within(list).getAllByRole("listitem");
    expect(open).toHaveTextContent("Not there yet");
    expect(done).toHaveTextContent("Added");
    fireEvent.change(within(open).getByLabelText("Add the template of Annals of Neurology"), {
      target: { files: [new File(["x"], "template.zip")] },
    });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].url).toBe("/projects/demo/templates/t1/upload");
  });
});

describe("Checklists", () => {
  it("opens the one the journal asks for and saves a tick and a note", async () => {
    const sent = renderPage({ target: "ann" });
    const part = await screen.findByRole("region", { name: "Checklists" });
    await waitFor(() => expect(within(part).getByLabelText("Checklist")).toHaveValue("strobe"));
    expect(within(part).getByRole("option", { name: "STROBE (0 of 2)" })).toBeInTheDocument();
    expect(within(part).queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(within(part).getByRole("checkbox", { name: "STROBE item 1" }));
    await waitFor(() => expect(within(part).getByText("1 of 2 done")).toBeInTheDocument());
    expect(sent[0]).toEqual({
      url: "/projects/demo/checklists/strobe/strobe_0",
      method: "PATCH",
      body: { checked: true },
    });
    fireEvent.click(within(part).getAllByRole("button", { name: /^Add a note/ })[0]);
    const input = within(part).getByRole("textbox", { name: "Note for STROBE item 1" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Methods, page 3" } });
    fireEvent.click(within(part).getByRole("button", { name: "Save" }));
    expect(await within(part).findByText("Methods, page 3")).toBeInTheDocument();
    expect(sent[1].body).toEqual({ checked: true, note: "Methods, page 3" });
    expect(within(part).queryByRole("textbox")).not.toBeInTheDocument();
  });
});

describe("Checks", () => {
  it("shows what was found first, in plain words", async () => {
    const sent = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Run the checks" }));
    expect(await screen.findByText("2 of 6 checks found something")).toBeInTheDocument();
    const list = rows("Results of the checks").map((row) => row.textContent);
    expect(list[0]).toMatch(/Numbers.*1 problem/);
    expect(within(screen.getByRole("list", { name: "Results of the checks" })).getByText("Reported 0.84 != source 0.48.")).toBeInTheDocument();
    expect(screen.queryByText("numeric_diff")).not.toBeInTheDocument();
    expect(screen.getByText("Nothing found by: Citations, Data and scripts, Journal style and Version for AI readers.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "manuscript/main.tex, line 14" })).toHaveAttribute(
      "href",
      "/projects/demo/files?path=manuscript%2Fmain.tex"
    );
    // Patient data can never be waved through.
    expect(screen.getAllByRole("button", { name: "Leave it as it is" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Leave it as it is" }));
    const question = await screen.findByRole("alertdialog");
    fireEvent.change(within(question).getByLabelText("Why?"), { target: { value: "Rounded" } });
    fireEvent.click(within(question).getByRole("button", { name: "Leave it" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1]).toMatchObject({
      url: "/projects/demo/auditors/waivers",
      body: { auditor_name: "numeric_diff", finding_hash: "h1", rationale: "Rounded" },
    });
    expect(sent[2].url).toBe("/projects/demo/auditors/run");
    expect(screen.getByText("Known row drop").closest("details")).not.toHaveAttribute("open");
  });
});

describe("Practice reviews", () => {
  const PACKET = {
    id: "p1",
    round_num: 1,
    roles: [
      { role: "methods", title: "Methods reviewer", focus: "Statistics", prompt: "Read it" },
      { role: "editor", title: "Editor", prompt: "Read it too" },
    ],
    reports: [
      {
        id: "r1",
        reviewer_role: "methods",
        verdict: "minor_revision",
        summary: "Mostly fine.",
        findings: [{ severity: "major", section: "Results", finding: "No interval given", recommendation: "Add it" }],
      },
    ],
  };

  it("shows a round as one row until it is opened", async () => {
    renderPage({ packets: [PACKET] });
    const button = await screen.findByRole("button", { name: /^Round 1/ });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveTextContent("1 of 2 reviews in");
    fireEvent.click(button);
    expect(screen.getByText("Small changes needed")).toBeInTheDocument();
    expect(screen.getByText("No interval given")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy the instructions for Editor" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy the instructions for Methods reviewer" })).not.toBeInTheDocument();
  });

  it("starts a round", async () => {
    const sent = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Start a round" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: "/projects/demo/reviews", method: "POST" });
  });
});

describe("ZIP file for the journal", () => {
  it("makes it with the two choices from the fold", async () => {
    const sent = renderPage();
    const part = await screen.findByRole("region", { name: "ZIP file for the journal" });
    expect(within(part).getByText("What goes in").closest("details")).not.toHaveAttribute("open");
    fireEvent.click(within(part).getByRole("checkbox", { name: "Scripts, protocol and results" }));
    fireEvent.click(within(part).getByRole("button", { name: "Make the ZIP file" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      url: "/projects/demo/export-bundle",
      method: "POST",
      body: { include_ai_publication: true, include_reproducibility_code: true },
    });
  });

  it("says why it could not be made and where to go", async () => {
    renderPage({ exportFails: { status: 403, code: "GATE_REQUIRED", message: "Cannot enter 'submission_bundle' until human signs off or waives 'gate_5_presubmission' in the OpenResearchStudio UI." } });
    fireEvent.click(await screen.findByRole("button", { name: "Make the ZIP file" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The ZIP file was not made. Gate 5 is not signed yet.");
    expect(within(alert).getByRole("link", { name: "Open the gates" })).toHaveAttribute(
      "href",
      "/projects/demo/pipeline"
    );
  });

  it("lists earlier files, and checks one on request", async () => {
    const sent = renderPage({
      bundles: [1, 2, 3, 4].map((n) => ({
        filename: `bundle-${n}.zip`,
        rel_path: `submission/bundle-${n}.zip`,
        size_bytes: 2048,
        modified_at: "2026-12-30T10:00:00Z",
        download_url: `/bundle-${n}.zip`,
      })),
    });
    await screen.findByText("bundle-1.zip");
    expect(rows("Earlier ZIP files")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Show 1 more" }));
    expect(rows("Earlier ZIP files")).toHaveLength(4);
    expect(screen.getByRole("link", { name: "Download bundle-2.zip" })).toHaveAttribute("href", "/bundle-2.zip");
    fireEvent.click(screen.getByRole("button", { name: "Check bundle-2.zip" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      url: "/projects/demo/ai-twin/verify-bundle",
      body: { rel_path: "submission/bundle-2.zip" },
    });
  });

  it("keeps the end of the log when the PDF could not be built", async () => {
    renderPage({ pdf: { ok: false, log_excerpt: "! Undefined control sequence." } });
    fireEvent.click(await screen.findByRole("button", { name: "Only the manuscript" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "As a PDF" }));
    expect(await screen.findByText("The PDF could not be built.")).toBeInTheDocument();
    expect(screen.getByText("! Undefined control sequence.")).toBeInTheDocument();
  });
});

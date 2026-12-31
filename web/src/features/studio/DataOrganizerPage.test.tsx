import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import DataOrganizerPage from "./DataOrganizerPage";
import type { DatasetItem } from "./studioApi";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const stride: DatasetItem = {
  id: "ds-1",
  name: "Stride features",
  source_kind: "local_upload",
  storage_mode: "managed",
  local_path: "/studio/datasets/ds-1",
  privacy_tier: "restricted-phi",
  sha256_root: "bcb3f5dc2ff50d8793d0",
  size_bytes: 2294,
  file_count: 1,
  schema: { format: ".csv", columns: ["speed", "visit"], sample_rows: [["1.05", "first"]] },
  phi_findings: [],
  column_tags: { visit: "phi" },
  projects: [{ project_id: "p1", role: "primary" }],
};

const visits: DatasetItem = {
  ...stride,
  id: "ds-2",
  name: "Clinic visits",
  storage_mode: "linked",
  local_path: "/data/visits.csv",
  privacy_tier: "deidentified",
  size_bytes: 48,
  file_count: 3,
  schema: { format: ".zip" },
  phi_findings: [
    {
      kind: "phi_column",
      severity: "high",
      column: "mrn",
      detail: "Column 'mrn' matches mrn identifier pattern.",
      finding_hash: "h1",
      disposition: "unreviewed",
    },
    {
      kind: "phi_column",
      severity: "medium",
      column: "zip",
      detail: "Column 'zip' matches zip identifier pattern.",
      finding_hash: "h2",
      disposition: "dismissed_fp",
    },
  ],
  column_tags: {},
  projects: [],
};

function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}

function open(url: string, datasets: DatasetItem[] = [stride, visits], requests: unknown[] = []) {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input).replace("/api/v1/studio", "");
    const method = init?.method ?? "GET";
    if (path === "/projects") {
      return jsonResponse({
        projects: [
          { id: "p1", slug: "study-a", name: "Study A" },
          { id: "p2", slug: "study-b", name: "Study B" },
        ],
      });
    }
    if (path === "/datasets") return jsonResponse({ datasets });
    if (path.startsWith("/human-requests")) return jsonResponse({ requests });
    if (path.endsWith("/pilot")) {
      return jsonResponse({
        dataset_id: "ds-1",
        report: {
          file: "strides.csv",
          sampled_rows: 96,
          column_count: 2,
          columns: [],
          missing_pct: 3.1,
          has_group_id: false,
          phi_findings: [],
          feasibility_score: 72,
          recommendation: "caution",
          warnings: ["Moderate missingness in sample: 3.1%."],
        },
      });
    }
    if (path === "/datasets/discover") {
      return jsonResponse({
        topic: "gait",
        candidates: [
          {
            source: "zenodo",
            dataset_id: "z1",
            title: "Open gait recordings",
            license: "cc-by-4.0",
            url: "https://zenodo.org/records/1",
          },
        ],
        errors: [{ source: "openml", error: "HTTP 500" }],
      });
    }
    if (path === "/datasets/mine-literature") {
      return jsonResponse({
        topic: "gait",
        queries_run: ["gait"],
        papers_analyzed: 12,
        saved_papers_scanned: 0,
        papers_with_datasets: 1,
        errors: [],
        datasets: [
          {
            dataset_key: "gaitpdb",
            name: "Gait in Parkinson's",
            registry: "PhysioNet",
            url: "https://physionet.org/content/gaitpdb/",
            access_type: "open",
            modality: "unknown",
            source_confidence: "registry",
            lookup_query: "gaitpdb",
            paper_count: 1,
            total_citations: 1204,
            code_available_papers: 0,
            comparison_note: "Used in 1 matched paper. Compare via Tier 2 re-implementation.",
            papers: [
              {
                title: "Stride timing in early disease",
                year: 2021,
                venue: "",
                doi: null,
                pmid: null,
                citation_count: 1204,
                publisher_url: "https://example.org/p1",
                from_saved_library: false,
                code_urls: [],
                code_url_detected: false,
                metric_snippets: [],
              },
            ],
          },
        ],
      });
    }
    if (path === "/datasets/upload" && (init?.body as FormData).get("name") === "bad.csv") {
      return jsonResponse({ error: { code: "X", message: "The file is empty." } }, 400);
    }
    if (method !== "GET") return jsonResponse({ dataset: datasets[0] });
    return jsonResponse({}, 404);
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/data" element={<DataOrganizerPage />} />
          <Route path="/projects/:slug/data" element={<DataOrganizerPage />} />
          <Route path="*" element={null} />
        </Routes>
        <Address />
        <AskViewport />
      </QueryClientProvider>
    </MemoryRouter>
  );
  return {
    /** What was sent, as [method, path, body]. */
    sent: () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method && init.method !== "GET")
        .map(([input, init]) => [
          init!.method,
          String(input).replace("/api/v1/studio", ""),
          typeof init!.body === "string" ? JSON.parse(init!.body) : init!.body,
        ]),
  };
}

const row = (name: string) => screen.findByRole("button", { name: new RegExp(`^${name}`) });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DataOrganizerPage", () => {
  it("lists the data in plain words, and shows only what is wrong", async () => {
    open("/data");
    const first = await row("Stride features");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Data$/);
    expect(first).toHaveAttribute("aria-expanded", "false");
    const list = screen.getByRole("list", { name: "Data" });
    const [one, two] = within(list).getAllByRole("listitem");
    expect(one).toHaveTextContent("Patient data");
    expect(one).toHaveTextContent("1 file");
    expect(one).toHaveTextContent("Study A");
    expect(one).not.toHaveTextContent(/to check/);
    expect(two).toHaveTextContent("3 files");
    expect(two).toHaveTextContent("1 finding to check");
    expect(screen.queryByLabelText("Search data")).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /workstation|zero-copy|managed|\bPHI\b|\btier\b|restricted-phi|\bMCPs?\b|schema|pilot|feasib|benchmark mining|registry|drop target|unregister|fingerprint/i
    );
  });

  it("opens one dataset at a time, and keeps it in the address", async () => {
    open("/data");
    fireEvent.click(await row("Stride features"));
    expect(screen.getByTestId("address")).toHaveTextContent("/data?dataset=ds-1");
    const table = screen.getByRole("table");
    expect(within(table).getByText("1.05")).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /visit.*Patient data/ })).toBeInTheDocument();
    expect(within(table).queryByRole("button")).toBeNull();

    fireEvent.click(await row("Clinic visits"));
    expect(screen.getByTestId("address")).toHaveTextContent("/data?dataset=ds-2");
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(await row("Clinic visits"));
    expect(screen.getByTestId("address")).toHaveTextContent(/^\/data$/);
  });

  it("asks about each finding, and keeps the answered ones folded", async () => {
    const { sent } = open("/data?dataset=ds-2");
    expect(await screen.findByText("mrn")).toBeVisible();
    expect(screen.getByText("zip").closest("details")).not.toHaveAttribute("open");
    press("Yes, patient data");
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual([
      "POST",
      "/datasets/ds-2/phi-findings/h1/decide",
      expect.objectContaining({ decision: "confirmed_phi", column: "mrn", escalate_dataset: true }),
    ]);
    await waitFor(() => expect(screen.getByRole("button", { name: "No" })).toBeEnabled());
    press("No");
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1][2]).toEqual(
      expect.objectContaining({ decision: "dismissed_fp", column: "mrn", escalate_dataset: false })
    );
  });

  it("lets an answered finding be changed", async () => {
    const { sent } = open("/data?dataset=ds-2");
    await screen.findByText("zip");
    const answered = screen.getByText("zip").closest("li")!;
    fireEvent.click(within(answered).getByText("Change"));
    fireEvent.click(within(answered).getByText("Yes, patient data"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0][1]).toBe("/datasets/ds-2/phi-findings/h2/decide");
  });

  it("asks before patient data loses its protection", async () => {
    const { sent } = open("/data?dataset=ds-1");
    await screen.findByRole("table");
    const section = screen.getByRole("region", { name: "Stride features" });
    const kind = within(section).getByLabelText("Kind of data");
    expect(kind).toHaveValue("restricted-phi");
    fireEvent.change(kind, { target: { value: "public" } });
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent(/cloud agents may then see its rows/i);
    fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent()).toHaveLength(0);

    fireEvent.change(kind, { target: { value: "public" } });
    const again = await screen.findByRole("alertdialog");
    fireEvent.change(within(again).getByLabelText("Reason (optional)"), {
      target: { value: "Names were removed" },
    });
    fireEvent.click(within(again).getByRole("button", { name: "Change" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual([
      "PATCH",
      "/datasets/ds-1",
      { privacy_tier: "public", rationale: "Names were removed" },
    ]);
  });

  it("says what a column holds, and asks before one stops being patient data", async () => {
    const { sent } = open("/data?dataset=ds-1");
    const speed = await screen.findByLabelText("What speed holds");
    expect(speed.closest("details")).not.toHaveAttribute("open");
    // Nobody has said anything about this column, so the page must not call it harmless.
    expect(speed).toHaveDisplayValue("Not set");
    expect(within(speed).getAllByRole("option", { hidden: true }).map((o) => o.textContent)).toEqual([
      "Not set",
      "Nothing personal",
      "Could help identify someone",
      "Patient data",
    ]);
    fireEvent.change(speed, { target: { value: "quasi-id" } });
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual(["PATCH", "/datasets/ds-1", { column_tags: { speed: "quasi-id" } }]);

    await waitFor(() => expect(screen.getByLabelText("What visit holds")).toBeEnabled());
    expect(screen.getByLabelText("What visit holds")).toHaveDisplayValue("Patient data");
    fireEvent.change(screen.getByLabelText("What visit holds"), { target: { value: "safe" } });
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Change" })
    );
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1][2]).toEqual({ column_tags: { visit: "safe" } });
  });

  it("puts data in a project and takes it out", async () => {
    const { sent } = open("/data?dataset=ds-1");
    const add = await screen.findByLabelText("Add to a project");
    expect(within(add).queryByRole("option", { name: "Study A" })).toBeNull();
    fireEvent.change(add, { target: { value: "p2" } });
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual([
      "POST",
      "/datasets/ds-1/projects",
      { project_id: "p2", role: "primary" },
    ]);
    const takeOut = screen.getByRole("button", { name: "Take out of Study A" });
    await waitFor(() => expect(takeOut).toBeEnabled());
    fireEvent.click(takeOut);
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].slice(0, 2)).toEqual(["DELETE", "/datasets/ds-1/projects/p1"]);
  });

  it("does nothing when the words beside a button are pressed", async () => {
    const { sent } = open("/data?dataset=ds-1");
    const projects = await screen.findByRole("group", { name: "Projects" });
    fireEvent.click(within(projects).getByText("Projects"));
    fireEvent.click(await within(projects).findByText("Study A"));
    expect(sent()).toHaveLength(0);
  });

  it("removes data only after a yes, and says that the files stay", async () => {
    const { sent } = open("/data?dataset=ds-1");
    await screen.findByRole("table");
    press("Remove from the studio");
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent(/No files are deleted/);
    expect(sent()).toHaveLength(0);
    fireEvent.click(within(question).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].slice(0, 2)).toEqual(["DELETE", "/datasets/ds-1"]);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
  });

  it("checks the quality and says what came out", async () => {
    open("/data?dataset=ds-1");
    await screen.findByRole("table");
    press("Check the quality");
    expect(await screen.findByText("Use with care")).toBeInTheDocument();
    expect(screen.getByText(/72 of 100/)).toBeInTheDocument();
    expect(screen.getByText(/96 rows/)).toBeInTheDocument();
    expect(screen.getByText("Moderate missingness in sample: 3.1%.")).toBeInTheDocument();
  });

  it("uploads every file with the kind of data, and names the one that failed", async () => {
    const { sent } = open("/projects/study-a/data");
    await row("Stride features");
    expect(screen.queryByRole("button", { name: /^Clinic visits/ })).toBeNull();
    const section = screen.getByRole("region", { name: "Add data" });
    const kind = within(section).getByLabelText("Kind of data");
    expect(kind).toHaveValue("deidentified");
    fireEvent.change(kind, { target: { value: "restricted-phi" } });
    expect(section).toHaveTextContent("Cloud agents cannot see its rows.");
    expect(within(section).getByRole("button", { name: "Choose files" })).toBeEnabled();
    fireEvent.change(screen.getByTestId("dataset-file-input"), {
      target: { files: ["a.csv", "bad.csv", "c.csv"].map((name) => new File(["x"], name)) },
    });
    await waitFor(() => expect(sent()).toHaveLength(3));
    const bodies = sent().map(([, , body]) => body as FormData);
    expect(bodies.map((b) => b.get("name"))).toEqual(["a.csv", "bad.csv", "c.csv"]);
    expect(bodies.map((b) => b.get("privacy_tier"))).toEqual(Array(3).fill("restricted-phi"));
    expect(bodies.map((b) => b.get("project_id"))).toEqual(Array(3).fill("study-a"));
    await waitFor(() =>
      expect(within(section).getByRole("alert")).toHaveTextContent("bad.csv: The file is empty.")
    );
  });

  it("points to what an agent waits for", async () => {
    open("/data", [], [
      { id: "r1", title: "Download cohort B", kind: "dataset_download", priority: "blocking" },
      { id: "r2", title: "Send the codebook", kind: "file_upload", priority: "normal" },
      { id: "r3", title: "A question", kind: "decision_or_input", priority: "normal" },
    ]);
    expect(await screen.findByRole("link", { name: "Download cohort B" })).toHaveAttribute(
      "href",
      "/inbox?id=r1"
    );
    expect(screen.getByRole("link", { name: "1 more" })).toHaveAttribute(
      "href",
      "/inbox?tab=requests"
    );
    expect(screen.getByRole("heading", { name: "No data yet" })).toBeInTheDocument();
  });

  it("finds open data in papers and in public archives", async () => {
    open("/data");
    await row("Stride features");
    fireEvent.click(screen.getByText("Find open data"));
    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "gait" } });
    press("Search");
    expect(await screen.findByRole("link", { name: "Gait in Parkinson's" })).toHaveAttribute(
      "href",
      "https://physionet.org/content/gaitpdb/"
    );
    expect(screen.getByText("Free to download")).toBeInTheDocument();
    expect(screen.getByText("Used in 1 paper").closest("details")).not.toHaveAttribute("open");

    fireEvent.click(screen.getByRole("tab", { name: "Public archives" }));
    press("Search");
    expect(await screen.findByRole("link", { name: "Open gait recordings" })).toBeInTheDocument();
    expect(screen.getByText(/OpenML did not answer/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Ask your agent to get it" })).toHaveLength(1);
  });

  it("offers a search once the list is long", async () => {
    open("/data", Array.from({ length: 7 }, (_, i) => ({ ...stride, id: `d${i}`, name: `Set ${i}` })));
    await row("Set 0");
    fireEvent.change(screen.getByLabelText("Search data"), { target: { value: "set 3" } });
    expect(screen.getByRole("button", { name: /^Set 3/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Set 4/ })).toBeNull();
  });
});

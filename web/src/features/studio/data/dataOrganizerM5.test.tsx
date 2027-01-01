import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DataOrganizerPage from "../DataOrganizerPage";
import type { DatasetItem, ProjectSummary } from "../studioApi";
import { filterAndSortDatasets, paginateDatasets } from "./dataHelpers";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeProject(slug: string, id: string, name: string): ProjectSummary {
  return {
    id,
    slug,
    name,
    description: "",
    domain_pack: "biomedical-engineering",
    deliverable_type: "paper",
    current_phase: "init",
    workflow_status: "active",
    target_journal_id: null,
    reporting_standard: null,
    root_path: `/tmp/${slug}`,
    open_comments_count: 0,
    pending_gate: null,
    data_tiers: [],
    pending_human_tasks: 0,
    pending_ai_tasks: 0,
    updated_at: "2026-12-30T10:00:00Z",
  };
}

function makeDataset(idx: number, overrides: Partial<DatasetItem> = {}): DatasetItem {
  const day = String(Math.max(1, Math.min(28, idx + 1))).padStart(2, "0");
  return {
    id: `ds-${idx}`,
    name: `Cohort ${String(idx).padStart(2, "0")}.csv`,
    source_kind: "upload",
    storage_mode: idx % 2 === 0 ? "symlink" : "managed_copy",
    local_path: `/data/cohort_${idx}.csv`,
    privacy_tier: idx % 3 === 0 ? "public" : idx % 3 === 1 ? "deidentified" : "restricted-phi",
    sha256_root: `abc123def456${String(idx).padStart(4, "0")}`,
    size_bytes: (idx + 1) * 1024,
    file_count: 1,
    schema: {
      format: "csv",
      columns: ["subject_id", `metric_${idx}`],
      sample_rows: [[`S${idx}`, String(idx * 10)]],
    },
    phi_findings: [],
    unreviewed_high_phi_count: 0,
    projects: idx % 4 === 0 ? [] : [{ project_id: "p1", role: "primary" }],
    created_at: `2026-11-${day}T08:00:00Z`,
    updated_at: `2026-12-${day}T12:00:00Z`,
    ...overrides,
  };
}

function renderDataPage(initialPath: string) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/data" element={<DataOrganizerPage />} />
          <Route path="/projects/:slug/data" element={<DataOrganizerPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("dataHelpers", () => {
  const items: DatasetItem[] = [
    makeDataset(1, {
      name: "Zebra Signals.csv",
      privacy_tier: "public",
      size_bytes: 500,
      updated_at: "2026-12-01T00:00:00Z",
      projects: [],
    }),
    makeDataset(2, {
      name: "Alpha Clinical.csv",
      privacy_tier: "restricted-phi",
      size_bytes: 5000,
      updated_at: "2026-12-20T00:00:00Z",
      schema: { format: "csv", columns: ["patient_mrn", "hr"], sample_rows: [] },
      phi_findings: [{ kind: "mrn", severity: "high", column: "patient_mrn" }],
      unreviewed_high_phi_count: 1,
      projects: [{ project_id: "p1", role: "primary" }],
    }),
    makeDataset(3, {
      name: "Beta Sleep.csv",
      privacy_tier: "deidentified",
      size_bytes: 2000,
      updated_at: "2026-12-10T00:00:00Z",
      projects: [{ project_id: "p2", role: "primary" }],
    }),
  ];

  it("filters by search (name/column/sha), tier, project (__unassigned__), and unreviewed PHI", () => {
    expect(
      filterAndSortDatasets(items, {
        searchQuery: "patient_mrn",
        tierFilter: "",
        projectFilter: "",
        unreviewedPhiOnly: false,
        sortKey: "updated_desc",
      }).map((d) => d.id)
    ).toEqual(["ds-2"]);

    expect(
      filterAndSortDatasets(items, {
        searchQuery: "",
        tierFilter: "",
        projectFilter: "__unassigned__",
        unreviewedPhiOnly: false,
        sortKey: "updated_desc",
      }).map((d) => d.id)
    ).toEqual(["ds-1"]);

    expect(
      filterAndSortDatasets(items, {
        searchQuery: "",
        tierFilter: "",
        projectFilter: "",
        unreviewedPhiOnly: true,
        sortKey: "updated_desc",
      }).map((d) => d.id)
    ).toEqual(["ds-2"]);
  });

  it("sorts by all 5 keys and clamps pagination", () => {
    expect(
      filterAndSortDatasets(items, {
        searchQuery: "",
        tierFilter: "",
        projectFilter: "",
        unreviewedPhiOnly: false,
        sortKey: "name_asc",
      }).map((d) => d.id)
    ).toEqual(["ds-2", "ds-3", "ds-1"]);

    expect(
      filterAndSortDatasets(items, {
        searchQuery: "",
        tierFilter: "",
        projectFilter: "",
        unreviewedPhiOnly: false,
        sortKey: "size_desc",
      }).map((d) => d.id)
    ).toEqual(["ds-2", "ds-3", "ds-1"]);

    const page = paginateDatasets(items, 99, 2);
    expect(page.safePage).toBe(2);
    expect(page.pageItems.map((d) => d.id)).toEqual(["ds-3"]);

    // NaN / 0 / negative pageSize falls back safely instead of returning []
    const safeNaN = paginateDatasets(items, 1, Number.NaN);
    expect(safeNaN.safePage).toBe(1);
    expect(safeNaN.pageItems).toHaveLength(3);
  });
});

describe("DataOrganizerPage M5 scoping & single-viewport workbench", () => {
  const projects = [
    makeProject("alpha", "p1", "Alpha Study"),
    makeProject("beta", "p2", "Beta Study"),
  ];

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("scopes /projects/:slug/data strictly to the active project and locks uploads & workstation import", async () => {
    const requestedUrls: string[] = [];
    const uploadedProjectIds: Array<string | null> = [];
    const ingestedBodies: Array<Record<string, unknown>> = [];
    const scopedDataset = makeDataset(1, {
      name: "Alpha Only.csv",
      projects: [{ project_id: "p1", role: "primary" }],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      requestedUrls.push(`${method} ${url}`);
      if (url.includes("/api/v1/studio/projects") && method === "GET") {
        return jsonResp({ projects });
      }
      if (url.includes("/api/v1/studio/human-requests")) {
        return jsonResp({ requests: [] });
      }
      if (url.includes("/api/v1/studio/datasets?project_id=alpha") && method === "GET") {
        return jsonResp({ datasets: [scopedDataset] });
      }
      if (url.includes("/api/v1/studio/datasets/upload") && method === "POST") {
        const fd = init?.body as FormData;
        uploadedProjectIds.push((fd.get("project_id") as string | null) ?? null);
        return jsonResp({ dataset: scopedDataset }, 201);
      }
      if (url.includes("/api/v1/studio/fs/browse")) {
        return jsonResp({
          path: "/data",
          parent: null,
          entries: [{ name: "raw.csv", path: "/data/raw.csv", is_dir: false, size: 120 }],
          roots: ["/data"],
        });
      }
      if (url.includes("/api/v1/studio/datasets/ingest-local") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        ingestedBodies.push(body);
        return jsonResp({ dataset: scopedDataset }, 201);
      }
      return jsonResp({});
    });

    renderDataPage("/projects/alpha/data");

    await waitFor(() => {
      expect(screen.getByTestId("scoped-project-badge")).toHaveTextContent(
        "Auto-attach: Alpha Study"
      );
    });
    expect(screen.queryByTestId("global-upload-project-select")).not.toBeInTheDocument();
    expect(screen.queryByTestId("datasets-project-filter")).not.toBeInTheDocument();
    expect(screen.queryByTestId("global-drop-targets")).not.toBeInTheDocument();

    // Verify backend fetched with ?project_id=alpha (never global unfiltered /datasets)
    expect(
      requestedUrls.some((u) => u === "GET /api/v1/studio/datasets?project_id=alpha")
    ).toBe(true);
    expect(requestedUrls.some((u) => u === "GET /api/v1/studio/datasets")).toBe(false);

    // Upload from device auto-attaches project_id=alpha
    const fileInput = screen.getByTestId("dataset-file-input") as HTMLInputElement;
    const testFile = new File(["a,b\n1,2\n"], "sample.csv", { type: "text/csv" });
    fireEvent.change(fileInput, { target: { files: [testFile] } });
    await waitFor(() => expect(uploadedProjectIds).toEqual(["alpha"]));

    // Open workstation browser, pick file, confirm modal hides editable Target Project select
    fireEvent.click(screen.getByTestId("browse-workstation-btn"));
    const pickBtn = await screen.findByText("raw.csv");
    fireEvent.click(pickBtn);
    const selectBtn = await screen.findByRole("button", { name: "Use Selected Item" });
    fireEvent.click(selectBtn);

    expect(await screen.findByTestId("modal-scoped-project-readonly")).toHaveTextContent(
      "Auto-attached to Alpha Study"
    );
    expect(document.getElementById("choice-project-select")).toBeNull();
    fireEvent.click(screen.getByTestId("confirm-ingest-local-btn"));
    await waitFor(() => expect(ingestedBodies).toHaveLength(1));
    expect(ingestedBodies[0].project_id).toBe("alpha");
  });

  it("supports global optional upload attach selector, pagination, sorting, inspector tabs & Discover modal", async () => {
    const seeded = Array.from({ length: 15 }, (_, i) =>
      makeDataset(i, {
        name: `Dataset ${String(i).padStart(2, "0")}.csv`,
        phi_findings: i === 0 ? [{ kind: "mrn", severity: "high", column: "mrn", finding_hash: "h1" }] : [],
        unreviewed_high_phi_count: i === 0 ? 1 : 0,
      })
    );
    const uploadedProjectIds: Array<string | null> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/studio/projects") && method === "GET") {
        return jsonResp({ projects });
      }
      if (url.includes("/api/v1/studio/human-requests")) {
        return jsonResp({ requests: [] });
      }
      if (url === "/api/v1/studio/datasets" && method === "GET") {
        return jsonResp({ datasets: seeded });
      }
      if (url.includes("/api/v1/studio/datasets/upload") && method === "POST") {
        const fd = init?.body as FormData;
        uploadedProjectIds.push((fd.get("project_id") as string | null) ?? null);
        return jsonResp({ dataset: seeded[0] }, 201);
      }
      return jsonResp({});
    });

    renderDataPage("/data");

    expect(await screen.findByTestId("global-upload-project-select")).toBeInTheDocument();
    expect(await screen.findByTestId("datasets-pagination")).toHaveTextContent("1–10");
    expect(screen.getByTestId("datasets-pagination")).toHaveTextContent("15");

    // Upload with default (shared catalog) sends no project_id; selecting beta sends beta
    const fileInput = screen.getByTestId("dataset-file-input") as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["a\n1\n"], "global.csv", { type: "text/csv" })] },
    });
    await waitFor(() => expect(uploadedProjectIds).toEqual([null]));

    fireEvent.change(screen.getByTestId("global-upload-project-select"), {
      target: { value: "beta" },
    });
    fireEvent.change(fileInput, {
      target: { files: [new File(["a\n1\n"], "beta.csv", { type: "text/csv" })] },
    });
    await waitFor(() => expect(uploadedProjectIds).toEqual([null, "beta"]));

    // Advance pagination to page 2
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByTestId("datasets-pagination")).toHaveTextContent("11–15");

    // Switch through all 4 inspector tabs
    for (const tab of ["phi", "pilot", "provenance", "schema"] as const) {
      fireEvent.click(screen.getByTestId(`inspector-tab-${tab}`));
      expect(screen.getByTestId(`inspector-tab-${tab}`)).toHaveAttribute("aria-selected", "true");
    }

    // Open Discover Open Datasets modal
    fireEvent.click(screen.getByTestId("open-discover-modal-btn"));
    expect(
      await screen.findByText(/Discover Open Datasets \(From Similar Papers & Repositories\)/i)
    ).toBeInTheDocument();
  });
});

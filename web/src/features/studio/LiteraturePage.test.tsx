import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LiteraturePage from "./LiteraturePage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderLit(path = "/projects/study-a/literature") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/projects/:slug/literature" element={<LiteraturePage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("LiteraturePage (M6 pagination, search, sort, summary)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("paginates, filters, sorts linked papers while preserving unfiltered summary, and filters paywall queue", async () => {
    const requestedUrls: string[] = [];

    const allPapers = Array.from({ length: 18 }, (_, i) => ({
      id: `p-${i + 1}`,
      title: `Paper Title ${String(i + 1).padStart(2, "0")}`,
      year: 2020 + (i % 5),
      venue: "Nature Methods",
      doi: `10.1000/p${i + 1}`,
      abstract: `Abstract ${i + 1}`,
      purpose: i % 3 === 0 ? "core-cited" : i % 3 === 1 ? "protocol-advisory" : "background",
      source_db: "openalex",
      symlink_path: i === 0 ? "literature/pdfs/p1.pdf" : null,
      oa_pdf_url: i === 1 ? "https://example.org/p2.pdf" : null,
      is_retracted: false,
    }));

    const summary = {
      total: 18,
      purpose_counts: {
        "core-cited": 6,
        "protocol-advisory": 6,
        background: 6,
        excluded: 0,
        other: 0,
      },
      year_counts: [
        { year: 2020, count: 4 },
        { year: 2021, count: 4 },
        { year: 2022, count: 4 },
        { year: 2023, count: 3 },
        { year: 2024, count: 3 },
      ],
      saved_keys: ["doi:10.1000/p1", "title:paper title 01"],
    };

    const paywallAll = [
      { id: "pw-1", title: "Open Gated Study", doi: "10.2000/open1", publisher_url: "https://doi.org/10.2000/open1", status: "queued", priority: 1 },
      { id: "pw-2", title: "Resolved Gated Study", doi: "10.2000/res1", publisher_url: "https://doi.org/10.2000/res1", status: "resolved", priority: 2 },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.startsWith("/api/v1/studio/projects/study-a/papers?")) {
        const qs = new URL(url, "http://localhost").searchParams;
        const limit = Number(qs.get("limit") ?? 15);
        const offset = Number(qs.get("offset") ?? 0);
        const q = (qs.get("q") ?? "").toLowerCase();
        const filtered = q ? allPapers.filter((p) => p.title.toLowerCase().includes(q)) : allPapers;
        return jsonResponse({
          papers: filtered.slice(offset, offset + limit),
          total: filtered.length,
          limit,
          offset,
          summary,
        });
      }
      if (url.startsWith("/api/v1/studio/projects/study-a/paywall-queue?")) {
        const qs = new URL(url, "http://localhost").searchParams;
        const status = qs.get("status") ?? "open";
        const q = (qs.get("q") ?? "").toLowerCase();
        const items = paywallAll.filter((item) => {
          const matchesStatus =
            status === "all"
              ? true
              : status === "open"
                ? item.status === "queued" || item.status === "opened"
                : item.status === "resolved" || item.status === "skipped";
          const matchesQ = !q || item.title.toLowerCase().includes(q);
          return matchesStatus && matchesQ;
        });
        return jsonResponse({
          items,
          total: items.length,
          counts: { queued: 1, opened: 0, resolved: 1, skipped: 0, open: 1, closed: 1, all: 2 },
          queued_keys: ["doi:10.2000/open1", "title:open gated study"],
        });
      }
      if (url === "/api/v1/studio/literature/search" && init?.method === "POST") {
        return jsonResponse({
          papers: [
            { title: "Paper Title 01", doi: "10.1000/p1", is_oa: true, source_db: "openalex" },
            { title: "Brand New Discovery", doi: "10.9999/new1", is_oa: false, source_db: "crossref" },
          ],
        });
      }
      if (url === "/api/v1/studio/projects/study-a") {
        return jsonResponse({ project: { root_path: "/tmp/study-a" } });
      }
      return jsonResponse({}, 404);
    });

    renderLit();

    // First page shows 1-15 of 18, landscape uses unfiltered summary
    expect(await screen.findByText("Showing 1–15 of 18")).toBeInTheDocument();
    expect(screen.getByText(/18 saved papers/)).toBeInTheDocument();
    expect(screen.getByText("Paper Title 01")).toBeInTheDocument();
    expect(screen.queryByText("Paper Title 16")).not.toBeInTheDocument();

    // Click Next page on Linked Papers
    fireEvent.click(screen.getAllByRole("button", { name: /^Next$/i })[0]);
    expect(await screen.findByText("Showing 16–18 of 18")).toBeInTheDocument();
    expect(screen.getByText("Paper Title 16")).toBeInTheDocument();

    // Change sort & pdf_status filter from page 2 -> resets directly to offset=0 with NO stale offset=15 request
    const beforeSortCount = requestedUrls.length;
    fireEvent.change(screen.getByLabelText("Sort linked papers"), { target: { value: "year_desc" } });
    fireEvent.change(screen.getByLabelText("Filter papers by PDF availability"), {
      target: { value: "has_pdf" },
    });
    await waitFor(() => {
      expect(
        requestedUrls.some((u) => u.includes("sort=year_desc") && u.includes("pdf_status=has_pdf") && u.includes("offset=0"))
      ).toBe(true);
    });
    const paperCallsAfterSort = requestedUrls
      .slice(beforeSortCount)
      .filter((u) => u.includes("/papers?") && u.includes("sort=year_desc"));
    expect(paperCallsAfterSort.some((u) => u.includes("offset=15"))).toBe(false);

    // Debounced search keeps unfiltered Landscape total at 18
    fireEvent.change(screen.getByLabelText("Search saved papers full text"), {
      target: { value: "Title 05" },
    });
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("q=Title+05"))).toBe(true);
    });
    expect(screen.getByText(/18 saved papers/)).toBeInTheDocument();

    // Paywall status tabs: switch from Open to Resolved
    expect(screen.getByText("Open Gated Study")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Resolved \(1\)/i }));
    expect(await screen.findByText("Resolved Gated Study")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Reopen/i })).toBeInTheDocument();

    // Multi-Source Search results show count, match off-page Saved key from summary, and Clear results button
    fireEvent.change(screen.getByPlaceholderText(/Search OpenAlex/i), {
      target: { value: "transformers" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Search$/i }));
    expect(await screen.findByText("Brand New Discovery")).toBeInTheDocument();
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(screen.getByText("2 results")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Clear results/i }));
    await waitFor(() => {
      expect(screen.queryByText("Brand New Discovery")).not.toBeInTheDocument();
    });
  });
});

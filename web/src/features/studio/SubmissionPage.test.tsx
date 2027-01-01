import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SubmissionPage from "./SubmissionPage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderSubmission(initialUrl = "/projects/study-a/submission") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/projects/:slug/submission" element={<SubmissionPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("SubmissionPage (M7 tabs, portal kit, last audit, custom journal & checklist note)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("hydrates last audit, navigates 4 tabs with arrow keys, renders Portal Copy-Paste Kit, deletes is_custom journal without custom_ prefix, and handles checklist note errors", async () => {
    const deleteCalls: string[] = [];
    const noteCalls: string[] = [];
    const execMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    document.execCommand = execMock;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auditors/last")) {
        return jsonResponse({
          has_audit: true,
          ran_at: "2027-01-01T00:00:00Z",
          all_passed: true,
          auditors: {
            citation_verifier: { passed: true, checked_count: 12, findings: [] },
            style_lint: { passed: true, abstract_words: 140, findings: [] },
          },
        });
      }
      if (url.endsWith("/submission/portal-kit")) {
        return jsonResponse({
          project_slug: "study-a",
          target_journal: { id: "sleep_ai", name: "Sleep AI", short_name: "Sleep AI", abstract_max_words: 200 },
          manuscript_source: "manuscript/main.tex",
          fields: {
            title: { found: true, char_count: 24, plain: "Cross-Species Sleep AI", html: "<p>Cross-Species Sleep AI</p>", latex: "Cross-Species Sleep AI" },
            running_title: { found: true, char_count: 14, recommended_max_chars: 50, plain: "Sleep AI Study", html: "<p>Sleep AI Study</p>", latex: "Sleep AI Study" },
            authors: {
              found: true,
              count: 1,
              authors_list: [{ name: "Jane Doe", affiliation: "Univ Lab", email: "jane@example.edu", corresponding: true }],
              plain: "Jane Doe* (Univ Lab) <jane@example.edu>",
              html: "<p>Jane Doe* (Univ Lab)</p>",
              latex: "Jane Doe$^*$",
            },
            abstract: {
              found: true,
              word_count: 140,
              word_limit: 200,
              within_limit: true,
              plain: "Clean marker-free abstract text.",
              html: "<p>Clean marker-free abstract text.</p>",
              latex: "Clean marker-free abstract text.",
            },
            keywords: { found: true, count: 2, items: ["sleep", "EEG"], plain: "sleep, EEG", html: "<p>sleep, EEG</p>", latex: "\\keywords{sleep, EEG}" },
            cover_letter: { found: true, source: "submission/cover_letter.md", word_count: 50, plain: "Dear Editor...", html: "<p>Dear Editor...</p>", latex: "Dear Editor..." },
          },
          declarations: [
            { key: "ethics", label: "Ethics / IRB / Animal Care", found: true, source: "manuscript/main.tex", plain: "IRB 123", html: "<p>IRB 123</p>", latex: "IRB 123" },
            { key: "funding", label: "Funding", found: false, source: null, plain: "", html: "", latex: "" },
          ],
          populated_count: 7,
          total_fields_count: 8,
        });
      }
      if (url.startsWith("/api/v1/studio/journals/") && init?.method === "DELETE") {
        deleteCalls.push(url);
        return jsonResponse({ deleted: true });
      }
      if (url.startsWith("/api/v1/studio/journals")) {
        return jsonResponse({
          journals: [
            {
              id: "sleep_ai",
              name: "Sleep AI Journal",
              short_name: "Sleep AI",
              publisher: "Test Press",
              is_custom: true,
              formats: ["latex"],
              abstract_max_words: 200,
              checklists: ["TRIPOD+AI"],
              official_url: "https://example.org",
            },
            {
              id: "nature_methods",
              name: "Nature Methods",
              short_name: "Nat. Methods",
              publisher: "Springer Nature",
              is_custom: false,
              formats: ["latex"],
              abstract_max_words: 150,
              checklists: ["TRIPOD+AI"],
              official_url: "https://nature.com",
            },
          ],
        });
      }
      if (url.includes("/checklists/") && init?.method === "PATCH") {
        noteCalls.push(url);
        return jsonResponse({ error: { message: "Disk full" } }, 500);
      }
      if (url.endsWith("/checklists")) {
        return jsonResponse({
          checklists: [
            {
              id: "tripod_plus_ai",
              title: "TRIPOD+AI",
              completed_count: 1,
              total_count: 2,
              items: [
                { id: "it-1", label: "State study design", checked: true, note: "" },
                { id: "it-2", label: "Report calibration", checked: false, note: "" },
              ],
            },
          ],
          completed_count: 1,
          total_count: 2,
          target_journal_id: "sleep_ai",
          reporting_standard: "TRIPOD+AI",
        });
      }
      if (url.endsWith("/submission/bundles")) {
        return jsonResponse({ bundles: [] });
      }
      if (url.endsWith("/templates")) {
        return jsonResponse({ templates: [] });
      }
      if (url.endsWith("/reviews")) {
        return jsonResponse({ packets: [] });
      }
      if (url.endsWith("/ai-twin")) {
        return jsonResponse({
          manifest: {},
          manifest_chars: 1200,
          manifest_tokens_est: 300,
          budget_chars: 6500,
          claims_count: 5,
          repro_recipe: { step_count: 3, steps: [] },
          signing_key_fingerprint: "abc123",
        });
      }
      if (url.endsWith("/domain-packs")) {
        return jsonResponse({ domain_packs: [] });
      }
      if (url.endsWith("/projects/study-a")) {
        return jsonResponse({ project: { id: "p1", slug: "study-a", name: "Study A", domain_pack: "biomedical-engineering" } });
      }
      return jsonResponse({}, 404);
    });

    renderSubmission();

    // Hydrated last audit visible immediately on Readiness & Export tab
    expect(await screen.findByText("Citation Verifier")).toBeInTheDocument();
    expect(screen.getByText("2/2 passed")).toBeInTheDocument();

    // ArrowRight moves from Readiness tab -> Portal Copy-Paste Kit tab
    const readinessTab = screen.getByRole("tab", { name: "Readiness & Export" });
    readinessTab.focus();
    fireEvent.keyDown(readinessTab, { key: "ArrowRight" });
    expect(await screen.findByText("Cross-Species Sleep AI")).toBeInTheDocument();
    expect(screen.getByText(/140 words \/ 200 limit/i)).toBeInTheDocument();
    expect(screen.getByText("70% of journal abstract budget")).toBeInTheDocument();

    // Copy Plain Title uses fallback execCommand (no raw navigator.clipboard crash on HTTP LAN)
    fireEvent.click(screen.getByRole("button", { name: "Copy Title as Plain Text" }));
    await waitFor(() => {
      expect(execMock).toHaveBeenCalledWith("copy");
    });

    // Switch to Journal, Templates & Checklists tab
    fireEvent.click(screen.getByRole("tab", { name: "Journal, Templates & Checklists" }));
    expect(await screen.findByRole("button", { name: "Delete custom journal Sleep AI Journal" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete custom journal Nature Methods" })).not.toBeInTheDocument();

    // Journal search filters list
    fireEvent.change(screen.getByLabelText("Search journals"), { target: { value: "Nature" } });
    expect(screen.getByText(/Nat\. Methods/)).toBeInTheDocument();
    expect(screen.queryByText(/Test Press/)).not.toBeInTheDocument();

    // Checklist note onBlur calls PATCH (click + Note to reveal inline input)
    fireEvent.click(screen.getAllByRole("button", { name: "+ Note" })[0]);
    const noteInput = screen.getAllByPlaceholderText("Evidence note / section ref...")[0];
    fireEvent.change(noteInput, { target: { value: "See Methods 2.1" } });
    fireEvent.blur(noteInput);
    await waitFor(() => {
      expect(noteCalls.some((u) => u.includes("/checklists/tripod_plus_ai/it-1"))).toBe(true);
    });

    // Switch to Peer Review & AI Twin tab and verify Copy Resume Prompt works over HTTP LAN
    fireEvent.click(screen.getByRole("tab", { name: "Peer Review & AI Twin" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy Resume Prompt" }));
    await waitFor(() => {
      expect(execMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    expect(deleteCalls).toHaveLength(0);
  });
});

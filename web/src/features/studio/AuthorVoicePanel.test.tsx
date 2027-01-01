import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as askModule from "@/components/ui/ask";
import { AuthorVoicePanel } from "./AuthorVoicePanel";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("AuthorVoicePanel", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders Science-First dashboard, submits first-author section sample, and scans edit diffs", async () => {
    const profilePayload = {
      profile: {
        enabled: true,
        updated_at: "2026-12-28T21:00:00Z",
        samples: [
          {
            id: "s1",
            title: "Thesis Ch. 3",
            source_name: "thesis.pdf",
            authorship_tier: "sole_author",
            weight: 1.0,
            authored_sections: ["methods"],
            word_count: 620,
            added_at: "2026-12-28T21:00:00Z",
          },
        ],
        metrics_overall: {
          word_count: 620,
          sentence_count: 25,
          sentence_len_median: 28.0,
          sentence_len_p25: 19.0,
          sentence_len_p75: 36.0,
          sentence_len_std: 8.1,
          paragraph_sentences_median: 4.0,
          active_we_ratio: 0.62,
          punctuation_per_100w: { commas: 5.2, semicolons: 0.3, colons: 0.4, parentheses: 1.1, em_dashes: 0.0 },
          hedging_counts: { suggests: 4 },
          transition_counts: { however: 3 },
          locked_terms: ["auroc"],
        },
        targets_overall: {
          word_count: 620,
          sentence_count: 25,
          sentence_len_median: 24.0,
          sentence_len_p25: 19.0,
          sentence_len_p75: 32.0,
          sentence_len_std: 8.1,
          paragraph_sentences_median: 4.0,
          active_we_ratio: 0.62,
          punctuation_per_100w: { commas: 5.2, semicolons: 0.3, colons: 0.4, parentheses: 1.1, em_dashes: 0.0 },
          hedging_counts: { suggests: 4 },
          transition_counts: { however: 3 },
          locked_terms: ["auroc"],
        },
        metrics_by_section: {},
        targets_by_section: {},
        exemplars: {
          methods: [
            {
              id: "ex1",
              section: "methods",
              sample_title: "Thesis Ch. 3",
              authorship_tier: "sole_author",
              weight: 1.0,
              word_count: 64,
              text: "We evaluated acoustic features using subject-grouped cross-validation to prevent identity leakage across folds.",
            },
          ],
        },
        filtered_out_flaws: [
          {
            kind: "clamped_readability",
            scope: "overall",
            message: "Raw overall median sentence length (28.0 words) clamped to 24.0 words.",
          },
          {
            kind: "overclaiming_filtered",
            scope: "Thesis Ch. 3 (results)",
            message: 'Overclaiming phrase "proves that" excluded — never imitated.',
            snippet: "data proves that X causes Y",
          },
        ],
        learned_rules: [],
        custom_rules: ["Use exact N before percentages."],
        banned_phrases: ["delve", "tapestry"],
        locked_terms: ["AUROC"],
        disabled_exemplar_ids: [],
        skill_id: "lab:my-author-voice",
        skill_synced: true,
      },
    };

    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/studio/voice-profile" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(jsonResponse(profilePayload));
      }
      if (url === "/api/v1/studio/projects") {
        return Promise.resolve(jsonResponse({ projects: [{ id: "p1", slug: "study-a", name: "Study A" }] }));
      }
      if (url === "/api/v1/studio/voice-profile/samples" && init?.method === "POST") {
        return Promise.resolve(jsonResponse({ sample: { id: "s2" }, ...profilePayload }, 201));
      }
      if (url === "/api/v1/studio/voice-profile/samples/s1" && init?.method === "DELETE") {
        return Promise.resolve(jsonResponse({ deleted: "s1", ...profilePayload }));
      }
      if (url === "/api/v1/studio/voice-profile" && init?.method === "PATCH") {
        return Promise.resolve(jsonResponse(profilePayload));
      }
      if (url === "/api/v1/studio/voice-profile/learn-from-edits" && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse({
            commits_scanned: 2,
            files_scanned: 2,
            candidate_rules: [
              { id: "r1", kind: "lexical_swap", rule: "Prefer 'use' over 'utilize'.", evidence_count: 2 },
            ],
            diff_snippets: [
              { project: "study-a", file: "manuscript/main.md", before: "We utilize X.", after: "We use X." },
            ],
            applied: false,
          })
        );
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal("fetch", fetchMock);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AuthorVoicePanel />
      </QueryClientProvider>
    );

    expect(await screen.findByText("Science-First Author Voice Profiler")).toBeInTheDocument();
    expect(screen.getByText(/lab:my-author-voice synced/i)).toBeInTheDocument();
    expect(screen.getByText(/raw 28w \(clamped\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Overclaiming phrase "proves that" excluded/i)).toBeInTheDocument();
    expect(screen.getByText(/We evaluated acoustic features/i)).toBeInTheDocument();

    // Switch to first-author sections + paste excerpt and submit
    fireEvent.click(screen.getByRole("button", { name: /First-Author \(My Sections Only\)/i }));
    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    fireEvent.change(screen.getByLabelText("Sample label"), { target: { value: "JBHI 2024" } });
    fireEvent.change(screen.getByLabelText("Writing sample text"), {
      target: { value: "# Methods\nWe applied LOSO validation cleanly across all participants." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Analyze & Add Sample/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) => String(u).includes("/voice-profile/samples") && (init as RequestInit)?.method === "POST"
        )
      ).toBe(true);
    });

    // Scan edit diffs
    fireEvent.click(screen.getByTestId("scan-edit-diffs-btn"));
    expect(await screen.findByText(/Prefer 'use' over 'utilize'/i)).toBeInTheDocument();

    // Dirty indicator on rules edit + Save & Sync Skill
    fireEvent.change(screen.getByLabelText(/Custom rules/i), {
      target: { value: "Use exact N before percentages.\nPrefer active verbs." },
    });
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Save & Sync Skill/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) => String(u) === "/api/v1/studio/voice-profile" && (init as RequestInit)?.method === "PATCH"
        )
      ).toBe(true);
    });

    // Confirm-guarded sample removal
    const confirmSpy = vi.spyOn(askModule, "askToConfirm").mockResolvedValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove Thesis Ch. 3" }));
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) => String(u).includes("/voice-profile/samples/s1") && (init as RequestInit)?.method === "DELETE"
        )
      ).toBe(true);
    });
  });
});

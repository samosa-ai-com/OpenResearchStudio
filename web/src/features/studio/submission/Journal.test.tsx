import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Journal } from "./Journal";

const postSpy = vi.fn().mockResolvedValue({ ok: true });

vi.mock("../studioApi", () => ({
  studioApi: {
    get: vi.fn((path: string) => {
      if (path.startsWith("/journals")) {
        return Promise.resolve({
          journals: [
            {
              id: "custom-1",
              name: "My Custom Journal",
              publisher: "Custom Press",
              formats: [],
              abstract_max_words: 250,
              author_guidelines_url: "https://example.org/guidelines",
              is_custom: true,
            },
          ],
        });
      }
      return Promise.resolve({
        checklists: [],
        completed_count: 0,
        total_count: 0,
        target_journal_id: null,
        reporting_standard: null,
      });
    }),
    post: (...args: unknown[]) => postSpy(...args),
    del: vi.fn().mockResolvedValue({ ok: true }),
  },
}));

describe("Journal custom journal handling", () => {
  it("allows selecting a custom journal without checklists and displays author_guidelines_url", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <Journal slug="demo" />
      </QueryClientProvider>
    );

    const link = await screen.findByRole("link", { name: "Author guidelines" });
    expect(link.getAttribute("href")).toBe("https://example.org/guidelines");

    fireEvent.click(screen.getByRole("button", { name: "Choose My Custom Journal" }));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/projects/demo/journal", {
        journal_id: "custom-1",
        reporting_standard: null,
      });
    });
  });
});

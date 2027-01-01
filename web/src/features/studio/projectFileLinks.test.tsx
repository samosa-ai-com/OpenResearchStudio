import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AutoLinkProjectFiles, ProjectFileLink } from "./AutoLinkProjectFiles";
import {
  buildProjectFileIndex,
  normalizeWorkspacePath,
  parsePathAndLine,
  resolveProjectRef,
  tokenizeProjectFileRefs,
} from "./projectFileLinks";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("projectFileLinks", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const sampleFiles = [
    { path: "protocol/journal_selection.yaml" },
    { path: "results/metrics.json" },
    { path: "manuscript/main.tex" },
    { path: "literature/gap_map.md" },
    { path: "src/dup/helper.py" },
    { path: "analysis/dup/helper.py" },
    { path: ".gitignore" },
  ];
  const sampleDirs = [{ path: "figures" }, { path: "results/tables" }];
  const index = buildProjectFileIndex(sampleFiles, sampleDirs, true);

  it("normalizes safe relative paths and rejects traversal/backslashes", () => {
    expect(normalizeWorkspacePath("./protocol/journal_selection.yaml")).toBe(
      "protocol/journal_selection.yaml"
    );
    expect(normalizeWorkspacePath("/results//metrics.json/")).toBe("results/metrics.json");
    expect(normalizeWorkspacePath("../etc/passwd")).toBe("");
    expect(normalizeWorkspacePath("results\\metrics.json")).toBe("");
  });

  it("builds file, ancestor dir, and unique basename indexes", () => {
    expect(index.files.has("protocol/journal_selection.yaml")).toBe(true);
    expect(index.dirs.has("protocol")).toBe(true);
    expect(index.dirs.has("results")).toBe(true);
    expect(index.dirs.has("results/tables")).toBe(true);
    expect(index.dirs.has("figures")).toBe(true);
    expect(index.uniqueBasenames.get("journal_selection.yaml")).toBe(
      "protocol/journal_selection.yaml"
    );
    expect(index.uniqueBasenames.get("metrics.json")).toBe("results/metrics.json");
    // Ambiguous basename and dotfile must not be auto-linked by basename alone
    expect(index.uniqueBasenames.has("helper.py")).toBe(false);
    expect(index.uniqueBasenames.has(".gitignore")).toBe(false);
  });

  it("parses :line and #Lline suffixes without mistaking filenames for URL schemes", () => {
    expect(parsePathAndLine("metrics.json:42")).toEqual({
      cleanPath: "metrics.json",
      line: 42,
      isDirHint: false,
    });
    expect(parsePathAndLine("protocol/journal_selection.yaml:12")).toEqual({
      cleanPath: "protocol/journal_selection.yaml",
      line: 12,
      isDirHint: false,
    });
    expect(parsePathAndLine("manuscript/main.tex#L18")).toEqual({
      cleanPath: "manuscript/main.tex",
      line: 18,
      isDirHint: false,
    });
    expect(parsePathAndLine("metrics.json:42:10")).toEqual({
      cleanPath: "metrics.json",
      line: 42,
      isDirHint: false,
    });
    expect(parsePathAndLine("https://example.com/metrics.json:42")).toBeNull();
    expect(parsePathAndLine("javascript:alert(1)")).toBeNull();
    expect(parsePathAndLine("mailto:alice@example.com")).toBeNull();
    expect(parsePathAndLine("PMID:12345678")).toBeNull();
    expect(parsePathAndLine("localhost:3000")).toBeNull();
    expect(parsePathAndLine("D:/data/metrics.json")).toBeNull();
    expect(parsePathAndLine("../../etc/passwd")).toBeNull();
  });

  it("tokenizes valid refs while excluding bare prose words, URLs, DOIs, dates, versions, and missing files", () => {
    const text = [
      "The results match our data and notes in manuscript prose.",
      "See (`protocol/journal_selection.yaml`), **protocol/journal_selection.yaml**,",
      "metrics.json:42, journal_selection.yaml:12,",
      "manuscript/main.tex#L18, results/, results/tables, and figures/.",
      "Ignore https://example.com/metrics.json, 10.1038/s41586-024-00001-x,",
      "PMID:12345678, localhost:3000,",
      "alice@example.org, 2026/12/31, 3/4, v1.2.3, helper.py, and missing/file.yaml.",
    ].join(" ");

    const segs = tokenizeProjectFileRefs(text, "my-study", index);
    const refs = segs.filter((s) => s.type === "ref");
    expect(refs.map((r) => [r.raw, r.resolved.href])).toEqual([
      [
        "protocol/journal_selection.yaml",
        "/projects/my-study/files?path=protocol%2Fjournal_selection.yaml",
      ],
      [
        "protocol/journal_selection.yaml",
        "/projects/my-study/files?path=protocol%2Fjournal_selection.yaml",
      ],
      ["metrics.json:42", "/projects/my-study/files?path=results%2Fmetrics.json&line=42"],
      [
        "journal_selection.yaml:12",
        "/projects/my-study/files?path=protocol%2Fjournal_selection.yaml&line=12",
      ],
      ["manuscript/main.tex#L18", "/projects/my-study/files?path=manuscript%2Fmain.tex&line=18"],
      ["results/", "/projects/my-study/files?dir=results"],
      ["results/tables", "/projects/my-study/files?dir=results%2Ftables"],
      ["figures/", "/projects/my-study/files?dir=figures"],
    ]);

    // Bare prose words must stay untouched plain text
    const rawRefs = refs.map((r) => r.raw);
    expect(rawRefs).not.toContain("results");
    expect(rawRefs).not.toContain("data");
    expect(rawRefs).not.toContain("notes");
    expect(rawRefs).not.toContain("manuscript");
  });

  it("allows explicit directory names without slash in ProjectFileLink", () => {
    const resolved = resolveProjectRef("demo", "results", index, { requireSlashForDir: false });
    expect(resolved).toEqual({
      exists: true,
      kind: "dir",
      path: "results",
      href: "/projects/demo/files?dir=results",
    });
  });

  it("renders AutoLinkProjectFiles and ProjectFileLink safely with and without Router/QueryClient", async () => {
    // Standalone without Router or QueryClient must not throw
    const { unmount } = render(
      <div>
        <AutoLinkProjectFiles slug="demo" text="Check protocol/journal_selection.yaml" />
        <ProjectFileLink slug="demo" path="results/metrics.json" forceExists />
      </div>
    );
    expect(screen.getByText("Check protocol/journal_selection.yaml")).toBeInTheDocument();
    const forcedLink = screen.getByRole("link", { name: "results/metrics.json" });
    expect(forcedLink).toHaveAttribute(
      "href",
      "/projects/demo/files?path=results%2Fmetrics.json"
    );
    unmount();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          files: sampleFiles,
          directories: sampleDirs,
        })
      )
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <div>
            <AutoLinkProjectFiles
              slug="demo"
              text="Updated metrics.json:42 and protocol/journal_selection.yaml; missing.txt stays plain."
            />
            <ProjectFileLink slug="demo" path="protocol/preregistration.md" showMissingState />
          </div>
        </QueryClientProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole("link", { name: "metrics.json:42" })).toHaveAttribute(
        "href",
        "/projects/demo/files?path=results%2Fmetrics.json&line=42"
      );
    });
    expect(screen.getByRole("link", { name: "protocol/journal_selection.yaml" })).toHaveAttribute(
      "href",
      "/projects/demo/files?path=protocol%2Fjournal_selection.yaml"
    );
    const missing = screen.getByText("protocol/preregistration.md");
    expect(missing.tagName).toBe("SPAN");
    expect(missing).toHaveAttribute("title", "protocol/preregistration.md — not created yet");
  });
});

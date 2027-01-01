import { describe, expect, it } from "vitest";
import {
  buildFileTree,
  filterFileTree,
  isBuildOrHiddenFile,
  parseCsv,
  pickInitialFile,
  renderMarkdownHtml,
  type FolderNode,
} from "./fileTreeUtils";

describe("fileTreeUtils", () => {
  const sampleFiles = [
    { path: ".gitignore", size: 42, is_symlink: false, ext: "" },
    { path: "notes/00_brief.md", size: 512, mtime: "2026-12-27T01:00:00Z", is_symlink: false, ext: ".md" },
    { path: "manuscript/main.tex", size: 4000, mtime: "2026-12-27T03:00:00Z", is_symlink: false, ext: ".tex" },
    { path: "manuscript/main.aux", size: 1200, mtime: "2026-12-27T03:00:00Z", is_symlink: false, ext: ".aux" },
    { path: "figures/fig1.png", size: 9000, mtime: "2026-12-27T02:00:00Z", is_symlink: false, ext: ".png" },
  ];
  const sampleDirs = [
    { path: "notes" },
    { path: "manuscript" },
    { path: "manuscript/template" },
    { path: "figures" },
    { path: "reviews" },
  ];

  it("identifies dotfiles and LaTeX build artifacts", () => {
    expect(isBuildOrHiddenFile(".gitignore")).toBe(true);
    expect(isBuildOrHiddenFile("manuscript/main.aux")).toBe(true);
    expect(isBuildOrHiddenFile("manuscript/main.synctex.gz")).toBe(true);
    expect(isBuildOrHiddenFile("manuscript/main.tex")).toBe(false);
    expect(isBuildOrHiddenFile("notes/00_brief.md")).toBe(false);
  });

  it("builds a hierarchical tree, filters hidden files, and rolls up comment counts", () => {
    const built = buildFileTree(
      sampleFiles,
      sampleDirs,
      {
        "figures/fig1.png": { total: 2, open: 1, stale: 1 },
        "manuscript/main.tex": { total: 1, open: 1, stale: 0 },
      },
      { showHidden: false, sortMode: "name" }
    );
    expect(built.hiddenCount).toBe(2);
    expect(built.visibleFileCount).toBe(3);

    const folders = built.nodes.filter((n): n is FolderNode => n.type === "folder");
    expect(folders.map((f) => f.name)).toEqual(["figures", "manuscript", "notes", "reviews"]);

    const figFolder = folders.find((f) => f.name === "figures")!;
    expect(figFolder.fileCount).toBe(1);
    expect(figFolder.openCommentCount).toBe(1);
    expect(figFolder.staleCommentCount).toBe(1);

    const msFolder = folders.find((f) => f.name === "manuscript")!;
    expect(msFolder.children.map((c) => c.name)).toEqual(["template", "main.tex"]);
  });

  it("filters tree branches and reports auto-expanded folders", () => {
    const built = buildFileTree(sampleFiles, sampleDirs, {}, { showHidden: true, sortMode: "name" });
    const filtered = filterFileTree(built.nodes, "fig1");
    expect(filtered.nodes).toHaveLength(1);
    expect(filtered.nodes[0].path).toBe("figures");
    expect(filtered.expandedPaths.has("figures")).toBe(true);
  });

  it("picks notes/00_brief.md before .gitignore as the initial file", () => {
    expect(pickInitialFile(sampleFiles)).toBe("notes/00_brief.md");
  });

  it("parses quoted CSV fields cleanly", () => {
    const parsed = parseCsv('name,note,score\n"A, B","he said ""hi""",0.91\nC,plain,0.82');
    expect(parsed.delimiter).toBe(",");
    expect(parsed.headers).toEqual(["name", "note", "score"]);
    expect(parsed.rows).toEqual([
      ["A, B", 'he said "hi"', "0.91"],
      ["C", "plain", "0.82"],
    ]);
  });

  it("renders Markdown safely while escaping raw HTML and blocking javascript: URLs", () => {
    const html = renderMarkdownHtml(
      '# Title\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) and [ok](https://example.com)\n\n| A | B |\n| - | - |\n| 1 | **2** |'
    );
    expect(html).toContain("<h1>Title</h1>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain("<table>");
    expect(html).toContain("<strong>2</strong>");
  });

  it("links relative Markdown references and auto-links only existing code/prose paths", () => {
    const existingFiles = new Set([
      "protocol/journal_selection.yaml",
      "figures/roc.png",
      "results/metrics.json",
    ]);
    const existingDirs = new Set(["protocol", "figures", "results"]);
    const uniqueBasenames = new Map([
      ["journal_selection.yaml", "protocol/journal_selection.yaml"],
      ["metrics.json", "results/metrics.json"],
    ]);

    const html = renderMarkdownHtml(
      [
        "See [Journal](protocol/journal_selection.yaml) and [ROC](../figures/roc.png).",
        "Also [`journal_selection.yaml`](protocol/journal_selection.yaml) with no nested links.",
        "Code refs: `results/metrics.json:12` and `missing/file.txt` and `results`.",
        "Prose ref: updated protocol/journal_selection.yaml using the results data.",
        "Blocked: [bad](javascript:alert(1)) and [escape](../../etc/passwd) and [pmid](PMID:12345678).",
      ].join("\n\n"),
      {
        projectSlug: "demo",
        filePath: "briefs/gate4.md",
        existingFiles,
        existingDirs,
        uniqueBasenames,
      }
    );

    expect(html).toContain(
      'href="/projects/demo/files?path=protocol%2Fjournal_selection.yaml" data-ors-internal-link="true"'
    );
    expect(html).toContain(
      'href="/projects/demo/files?path=figures%2Froc.png" data-ors-internal-link="true"'
    );
    expect(html).toContain(
      'href="/projects/demo/files?path=results%2Fmetrics.json&amp;line=12" data-ors-internal-link="true"'
    );
    // Non-existent code path and bare directory word stay unlinked
    expect(html).toContain("<code>missing/file.txt</code>");
    expect(html).toContain("<code>results</code>");
    expect(html).not.toContain('href="/projects/demo/files?dir=results"');
    // No nested anchors inside [(`code`)](link)
    expect(html).not.toMatch(/<a[^>]*>[^<]*<a\s/);
    // Unsafe schemes and traversal remain unlinked
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain("etc/passwd\"");
    expect(html).not.toContain("line=12345678");
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GateReviewPacket } from "../GateReviewPacket";
import { CsvQuickChart, hasVisualJsonShape, JsonQuickVisualizer } from "./DataQuickVisualizer";
import { buildSandboxedBriefHtml, HtmlBriefViewer } from "./HtmlBriefViewer";
import { classifyFile, renderMarkdownHtml, resolveRelativeProjectPath } from "./fileTreeUtils";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("v0.9 Visual Research Briefs & Scientific Renderers", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("classifies .html and .htm as html briefs", () => {
    expect(classifyFile("briefs/lit_review.html")).toBe("html");
    expect(classifyFile("briefs/summary.htm")).toBe("html");
    expect(classifyFile("src/app.py")).toBe("code");
  });

  it("resolves safe relative project paths and blocks traversal/unsafe schemes", () => {
    expect(resolveRelativeProjectPath("briefs/lit.md", "../figures/roc.png")).toBe(
      "figures/roc.png"
    );
    expect(resolveRelativeProjectPath("manuscript/main.md", "figures/fig1.png")).toBe(
      "manuscript/figures/fig1.png"
    );
    expect(resolveRelativeProjectPath("briefs/lit.md", "../../etc/passwd")).toBeNull();
    expect(resolveRelativeProjectPath("briefs/lit.md", "javascript:alert(1)")).toBeNull();
    expect(resolveRelativeProjectPath("briefs/lit.md", "/abs/path.png")).toBeNull();
  });

  it("renders KaTeX math, Mermaid placeholders, callouts, and safe relative images in Markdown", () => {
    const md = [
      "# Study Synthesis",
      "",
      "Inline math $a < b$ and currency \\$100 stay distinct.",
      "",
      "$$",
      "AUC = \\frac{1}{N} \\sum_{i=1}^{N} x_i",
      "$$",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[Search] --> B[Screen]",
      "```",
      "",
      "> [!IMPORTANT]",
      "> Check subject-grouped CV splits.",
      "",
      "![ROC Curve](../figures/roc.png)",
      "![Blocked](../../secret.png)",
    ].join("\n");

    const html = renderMarkdownHtml(md, {
      projectSlug: "demo-study",
      filePath: "briefs/gate1.md",
    });

    expect(html).toContain("katex");
    expect(html).toContain("$100");
    expect(html).toContain("ors-math-display");
    expect(html).toContain("ors-mermaid");
    expect(html).toContain("data-mermaid-b64=");
    expect(html).toContain("ors-callout-important");
    expect(html).toContain(
      "/api/v1/studio/projects/demo-study/file-raw?path=figures%2Froc.png"
    );
    expect(html).not.toContain("secret.png\"");
  });

  it("falls back to project-root image path when sibling path does not exist in fileIndex", () => {
    const html = renderMarkdownHtml("![Fig 0](figures/fig0.png)", {
      projectSlug: "demo-study",
      filePath: "results/TECHNICAL_REPORT.md",
      existingFiles: new Set(["results/TECHNICAL_REPORT.md", "figures/fig0.png"]),
    });
    expect(html).toContain(
      "/api/v1/studio/projects/demo-study/file-raw?path=figures%2Ffig0.png"
    );
    expect(html).not.toContain("results%2Ffigures%2Ffig0.png");
  });

  it("injects strict CSP and uses sandbox='allow-scripts' without allow-same-origin", () => {
    const wrapped = buildSandboxedBriefHtml("<h1>Interactive Brief</h1>");
    expect(wrapped).toContain("default-src 'none'");
    expect(wrapped).toContain("script-src 'unsafe-inline'");

    const withHead = buildSandboxedBriefHtml(
      "<html><head><title>X</title></head><body>ok</body></html>"
    );
    expect(withHead).toContain("Content-Security-Policy");

    render(<HtmlBriefViewer html="<h1>Brief</h1>" title="lit_brief.html" />);
    const iframe = screen.getByTestId("html-brief-iframe");
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.getAttribute("srcdoc")).toContain("default-src 'none'");
  });

  it("renders CSV quick charts and JSON pilot/metrics visualizers", () => {
    expect(hasVisualJsonShape('{"verdict":"GO","feasibility_score":88}', "pilot_report_card.json")).toBe(
      true
    );
    expect(hasVisualJsonShape('{"auc":0.92,"f1":0.85}', "results/metrics.json")).toBe(true);
    expect(hasVisualJsonShape('{"name":"config"}', "settings.json")).toBe(false);

    render(
      <CsvQuickChart
        headers={["model", "auc", "f1"]}
        rows={[
          ["SVM", "0.81", "0.77"],
          ["XGB", "0.92", "0.86"],
        ]}
      />
    );
    expect(screen.getByRole("img", { name: /Chart of auc/i })).toBeInTheDocument();
    expect(screen.getAllByText("0.865").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("0.92").length).toBeGreaterThanOrEqual(2);

    cleanup();
    render(
      <JsonQuickVisualizer
        rawText={JSON.stringify({
          verdict: "GO",
          feasibility_score: 94,
          checks: [{ name: "Subject grouping", status: "pass", detail: "Zero overlap" }],
        })}
        filePath="protocol/pilot_report_card.json"
      />
    );
    expect(screen.getByText("GO")).toBeInTheDocument();
    expect(screen.getByText("94/100")).toBeInTheDocument();
    expect(screen.getByText("Subject grouping")).toBeInTheDocument();
  });

  it("renders GateReviewPacket snapshot strip, artifact tabs, and inline preview", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/gate-packet/gate_1_direction")) {
          return Promise.resolve(
            jsonResponse({
              gate: {
                gate_key: "gate_1_direction",
                title: "Gate 1 — Research Direction & Hypotheses",
                status: "pending",
                summary: "Ready for sign-off",
                brief_path: "briefs/gate1.html",
              },
              brief_candidates: [
                {
                  path: "briefs/gate1.html",
                  name: "gate1.html",
                  kind: "html",
                  size: 120,
                  source: "attached",
                },
              ],
              artifacts: [
                {
                  path: "literature/gap_map.md",
                  name: "gap_map.md",
                  exists: true,
                  size: 50,
                  kind: "markdown",
                },
              ],
              figures: [],
              snapshot: {
                papers_total: 12,
                papers_by_purpose: { "core-cited": 7 },
                paywall_open_count: 2,
                open_comments: 1,
              },
            })
          );
        }
        if (url.includes("briefs%2Fgate1.html")) {
          return Promise.resolve(
            jsonResponse({ path: "briefs/gate1.html", content: "<h1>Lit Map</h1>" })
          );
        }
        if (url.includes("literature%2Fgap_map.md")) {
          return Promise.resolve(
            jsonResponse({ path: "literature/gap_map.md", content: "## Gap Summary" })
          );
        }
        return Promise.resolve(jsonResponse({}, 404));
      })
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <GateReviewPacket
            slug="demo"
            gateKey="gate_1_direction"
            gateTitle="Gate 1 — Research Direction & Hypotheses"
          />
        </QueryClientProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText("12")).toBeInTheDocument();
    expect(screen.getByText("Saved Papers")).toBeInTheDocument();
    expect(await screen.findByTestId("html-brief-iframe")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /gap_map\.md/i }));
    expect(await screen.findByText("Gap Summary")).toBeInTheDocument();
  });

  it("links journal_selection.yaml in GateReviewPacket for Gate 4", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/gate-packet/gate_4_journal")) {
          return Promise.resolve(
            jsonResponse({
              gate: {
                gate_key: "gate_4_journal",
                title: "Gate 4 — Target Journal",
                status: "pending",
                summary: "Review protocol/journal_selection.yaml",
              },
              brief_candidates: [],
              artifacts: [
                {
                  path: "protocol/journal_selection.yaml",
                  name: "journal_selection.yaml",
                  exists: true,
                  size: 120,
                  kind: "text",
                },
              ],
              figures: [],
              snapshot: {
                target_journal: "Nature",
                reporting_standard: "TRIPOD",
                open_templates_count: 0,
                journal_selection_exists: true,
              },
            })
          );
        }
        if (url.includes("/files")) {
          return Promise.resolve(
            jsonResponse({ files: [{ path: "protocol/journal_selection.yaml" }], directories: [] })
          );
        }
        if (url.includes("journal_selection.yaml")) {
          return Promise.resolve(
            jsonResponse({ path: "protocol/journal_selection.yaml", content: "journal: Nature" })
          );
        }
        return Promise.resolve(jsonResponse({}, 404));
      })
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <GateReviewPacket
            slug="demo"
            gateKey="gate_4_journal"
            gateTitle="Gate 4 — Target Journal"
          />
        </QueryClientProvider>
      </MemoryRouter>
    );

    const link = await screen.findByRole("link", { name: "journal_selection.yaml" });
    expect(link).toHaveAttribute(
      "href",
      "/projects/demo/files?path=protocol%2Fjournal_selection.yaml"
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  formatAnchorLabel,
  selectionToLineRange,
  serializePendingAnchor,
} from "./commentAnchors";
import { renderMarkdownHtml } from "./fileTreeUtils";

describe("commentAnchors", () => {
  it("serializes whole-file comments to empty object (never fake line 1)", () => {
    expect(serializePendingAnchor(null)).toEqual({});
    expect(formatAnchorLabel({})).toBeNull();
  });

  it("serializes and formats text, pin, pdf, and table anchors accurately", () => {
    const textA = serializePendingAnchor({
      kind: "text",
      line_start: 12,
      line_end: 15,
      quote: "  line twelve\n  to fifteen  ",
    });
    expect(textA).toEqual({ line_start: 12, line_end: 15, quote: "line twelve to fifteen" });
    expect(formatAnchorLabel(textA)).toBe("lines 12–15");

    expect(formatAnchorLabel({ line_start: 8 })).toBe("line 8");
    expect(formatAnchorLabel({ x_pct: 40, y_pct: 55 })).toBe("(40%, 55%)");

    const pdfQ = serializePendingAnchor({ kind: "pdf", page: 4, quote: "AUC = 0.91" });
    expect(pdfQ).toEqual({ page: 4, quote: "AUC = 0.91" });
    expect(formatAnchorLabel(pdfQ)).toBe("p. 4");

    const pdfPin = serializePendingAnchor({ kind: "pdf", page: 2, x_pct: 25, y_pct: 70 });
    expect(pdfPin).toEqual({ page: 2, x_pct: 25, y_pct: 70, w_pct: 4, h_pct: 4 });
    expect(formatAnchorLabel(pdfPin)).toBe("p. 2 (25%, 70%)");

    expect(formatAnchorLabel({ row: 7, quote: "a, b" })).toBe("row 7");
  });

  it("converts textarea selections into exact 1-based line ranges and handles trailing newline", () => {
    const text = "alpha\nbeta\ngamma\ndelta\n";
    expect(selectionToLineRange(text, 6, 11)).toEqual({
      line_start: 2,
      line_end: 2,
      quote: "beta",
    });
    expect(selectionToLineRange(text, 6, 16)).toEqual({
      line_start: 2,
      line_end: 3,
      quote: "beta gamma",
    });
  });

  it("emits 1-based data-line-start / data-line-end attributes when includeLineAttrs is enabled", () => {
    const md = "# Heading\n\nParagraph line 3\nline 4\n\n> Quoted line 6\n\n- item 8\n- item 9";
    const html = renderMarkdownHtml(md, { includeLineAttrs: true });
    expect(html).toContain('<h1 data-line-start="1" data-line-end="1">Heading</h1>');
    expect(html).toContain('<p data-line-start="3" data-line-end="4">Paragraph line 3<br />line 4</p>');
    expect(html).toContain('<blockquote data-line-start="6" data-line-end="6">');
    expect(html).toContain('<li data-line-start="8" data-line-end="8">item 8</li>');
    expect(html).toContain('<li data-line-start="9" data-line-end="9">item 9</li>');

    // Off by default so raw HTML tests remain unchanged
    expect(renderMarkdownHtml("# Heading")).toBe("<h1>Heading</h1>");
  });
});

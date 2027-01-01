export type PendingAnchor =
  | { kind: "pin"; x_pct: number; y_pct: number }
  | { kind: "text"; line_start: number; line_end?: number; quote?: string }
  | { kind: "pdf"; page: number; quote?: string; x_pct?: number; y_pct?: number }
  | { kind: "table"; row: number; quote?: string };

const MAX_QUOTE_LEN = 280;

export function trimQuote(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return undefined;
  return collapsed.length > MAX_QUOTE_LEN
    ? `${collapsed.slice(0, MAX_QUOTE_LEN - 1)}…`
    : collapsed;
}

/**
 * Serialize a PendingAnchor into the JSON anchor object persisted by the backend.
 * Whole-file comments (anchor === null) serialize strictly to `{}` — never a fake line 1.
 */
export function serializePendingAnchor(anchor: PendingAnchor | null): Record<string, unknown> {
  if (!anchor) return {};
  if (anchor.kind === "pin") {
    return { x_pct: anchor.x_pct, y_pct: anchor.y_pct, w_pct: 4, h_pct: 4 };
  }
  if (anchor.kind === "text") {
    const out: Record<string, unknown> = { line_start: anchor.line_start };
    if (anchor.line_end && anchor.line_end > anchor.line_start) {
      out.line_end = anchor.line_end;
    }
    const q = trimQuote(anchor.quote);
    if (q) out.quote = q;
    return out;
  }
  if (anchor.kind === "pdf") {
    const out: Record<string, unknown> = { page: anchor.page };
    const q = trimQuote(anchor.quote);
    if (q) out.quote = q;
    if (typeof anchor.x_pct === "number" && typeof anchor.y_pct === "number") {
      out.x_pct = anchor.x_pct;
      out.y_pct = anchor.y_pct;
      out.w_pct = 4;
      out.h_pct = 4;
    }
    return out;
  }
  const out: Record<string, unknown> = { row: anchor.row };
  const q = trimQuote(anchor.quote);
  if (q) out.quote = q;
  return out;
}

/**
 * Human-readable badge text for either a persisted comment anchor object or a PendingAnchor.
 * Returns null for whole-file comments (`{}`).
 */
export function formatAnchorLabel(
  anchor?: Record<string, unknown> | PendingAnchor | null
): string | null {
  if (!anchor) return null;
  const rec = anchor as Record<string, unknown>;
  const page = typeof rec.page === "number" && rec.page > 0 ? rec.page : undefined;
  const xPct = typeof rec.x_pct === "number" ? rec.x_pct : undefined;
  const yPct = typeof rec.y_pct === "number" ? rec.y_pct : undefined;
  const lineStart =
    typeof rec.line_start === "number" && rec.line_start > 0 ? rec.line_start : undefined;
  const lineEnd =
    typeof rec.line_end === "number" && rec.line_end > 0 ? rec.line_end : undefined;
  const row = typeof rec.row === "number" && rec.row > 0 ? rec.row : undefined;

  if (page !== undefined) {
    if (xPct !== undefined && yPct !== undefined) {
      return `p. ${page} (${xPct}%, ${yPct}%)`;
    }
    return `p. ${page}`;
  }
  if (xPct !== undefined && yPct !== undefined) {
    return `(${xPct}%, ${yPct}%)`;
  }
  if (lineStart !== undefined) {
    if (lineEnd !== undefined && lineEnd > lineStart) {
      return `lines ${lineStart}–${lineEnd}`;
    }
    return `line ${lineStart}`;
  }
  if (row !== undefined) {
    return `row ${row}`;
  }
  return null;
}

/**
 * Convert a `<textarea>` selection range into exact 1-based line numbers + trimmed quote.
 */
export function selectionToLineRange(
  text: string,
  selStart: number,
  selEnd: number
): { line_start: number; line_end: number; quote?: string } {
  const safeStart = Math.max(0, Math.min(text.length, selStart));
  const safeEnd = Math.max(safeStart, Math.min(text.length, selEnd));
  const countNewlines = (s: string) => {
    let n = 0;
    for (let i = 0; i < s.length; i += 1) {
      if (s.charCodeAt(i) === 10) n += 1;
    }
    return n;
  };
  const line_start = countNewlines(text.slice(0, safeStart)) + 1;
  let effectiveEnd = safeEnd;
  if (effectiveEnd > safeStart && text[effectiveEnd - 1] === "\n") {
    effectiveEnd -= 1;
  }
  const line_end = Math.max(line_start, countNewlines(text.slice(0, effectiveEnd)) + 1);
  const quote = effectiveEnd > safeStart ? trimQuote(text.slice(safeStart, safeEnd)) : undefined;
  return { line_start, line_end, quote };
}

function closestLineEl(node: Node | null, container: HTMLElement): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== container) {
    if (
      cur instanceof HTMLElement &&
      (cur.hasAttribute("data-line-start") || cur.hasAttribute("data-line-end"))
    ) {
      return cur;
    }
    cur = cur.parentNode;
  }
  return null;
}

/**
 * Extract a line-range + quote anchor from a DOM Selection inside a rendered
 * RichMarkdownViewer (which attaches `data-line-start` / `data-line-end` on blocks).
 */
export function extractMarkdownSelectionAnchor(
  container: HTMLElement | null
): PendingAnchor | null {
  if (!container || typeof window === "undefined") return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const quote = trimQuote(sel.toString());
  if (!quote) return null;
  const range = sel.getRangeAt(0);
  if (
    !container.contains(range.startContainer) &&
    !container.contains(range.endContainer)
  ) {
    return null;
  }
  const startEl = closestLineEl(range.startContainer, container);
  const endEl = closestLineEl(range.endContainer, container) ?? startEl;
  const startNum = Number(startEl?.getAttribute("data-line-start") ?? "0");
  const endNum = Number(
    endEl?.getAttribute("data-line-end") ?? endEl?.getAttribute("data-line-start") ?? "0"
  );
  if (startNum > 0) {
    return {
      kind: "text",
      line_start: startNum,
      line_end: endNum >= startNum ? endNum : startNum,
      quote,
    };
  }
  return { kind: "text", line_start: 1, quote };
}

/**
 * Extract a line-range anchor from a single clicked block element inside RichMarkdownViewer.
 */
export function extractMarkdownBlockAnchor(target: EventTarget | null): PendingAnchor | null {
  if (!(target instanceof HTMLElement)) return null;
  const block = target.closest<HTMLElement>("[data-line-start]");
  if (!block) return null;
  const startNum = Number(block.getAttribute("data-line-start") ?? "0");
  const endNum = Number(block.getAttribute("data-line-end") ?? startNum);
  if (!(startNum > 0)) return null;
  return {
    kind: "text",
    line_start: startNum,
    line_end: endNum >= startNum ? endNum : startNum,
    quote: trimQuote(block.textContent),
  };
}

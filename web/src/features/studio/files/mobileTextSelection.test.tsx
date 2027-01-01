import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isTouchContextMenuEvent } from "@/lib/pointer";
import { RichMarkdownViewer } from "./RichMarkdownViewer";

function mockMatchMedia(coarse: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("pointer: coarse") ? coarse : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  );
}

function renderViewer(onAnchorComment = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const content = "# Heading One\n\nFirst body paragraph for testing.\n\nSecond paragraph line.";
  render(
    <QueryClientProvider client={qc}>
      <RichMarkdownViewer content={content} onAnchorComment={onAnchorComment} />
    </QueryClientProvider>
  );
  return { onAnchorComment };
}

describe("Mobile touch text selection & comment bar", () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("classifies pointerType accurately and falls back to coarse pointer media query", () => {
    mockMatchMedia(true);
    expect(isTouchContextMenuEvent({ nativeEvent: Object.assign(new Event("contextmenu"), { pointerType: "touch" }) })).toBe(true);
    expect(isTouchContextMenuEvent({ nativeEvent: Object.assign(new Event("contextmenu"), { pointerType: "pen" }) })).toBe(true);
    expect(isTouchContextMenuEvent({ nativeEvent: Object.assign(new Event("contextmenu"), { pointerType: "mouse" }) })).toBe(false);
    expect(isTouchContextMenuEvent({ nativeEvent: new Event("contextmenu") })).toBe(true);

    mockMatchMedia(false);
    expect(isTouchContextMenuEvent({ nativeEvent: new Event("contextmenu") })).toBe(false);
  });

  it("preserves native long-press selection on touch and shows bottom Comment bar on selectionchange", async () => {
    mockMatchMedia(true);
    const { onAnchorComment } = renderViewer();

    const paragraph = screen.getByText(/First body paragraph/);
    const ctxEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    paragraph.dispatchEvent(ctxEvent);

    expect(ctxEvent.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Simulate OS native selection handles selecting text inside the paragraph
    const textNode = paragraph.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 20);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    document.dispatchEvent(new Event("selectionchange"));

    const bar = await screen.findByTestId("mobile-selection-comment-bar");
    expect(bar).toBeInTheDocument();
    expect(bar).toHaveTextContent("line 3");
    expect(bar).toHaveTextContent("First body paragraph");

    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(onAnchorComment).toHaveBeenCalledTimes(1));
    expect(onAnchorComment).toHaveBeenCalledWith({
      kind: "text",
      line_start: 3,
      line_end: 3,
      quote: "First body paragraph",
    });
  });

  it("keeps desktop right-click context menu working on fine pointers", async () => {
    mockMatchMedia(false);
    renderViewer();

    const paragraph = screen.getByText(/First body paragraph/);
    const ctxEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => {
      paragraph.dispatchEvent(ctxEvent);
    });

    expect(ctxEvent.defaultPrevented).toBe(true);
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Comment on block/i })).toBeInTheDocument();
  });

  it("keeps mobile SelectionCommentBar mounted when touch collapses selection before click", async () => {
    mockMatchMedia(true);
    const { onAnchorComment } = renderViewer();

    const paragraph = screen.getByText(/First body paragraph/);
    const textNode = paragraph.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 20);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));

    const bar = await screen.findByTestId("mobile-selection-comment-bar");
    // Simulate touchscreen tap: pointerdown hits bar, browser collapses selection & fires selectionchange BEFORE click
    fireEvent.pointerDown(bar);
    sel.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));

    expect(screen.getByTestId("mobile-selection-comment-bar")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(onAnchorComment).toHaveBeenCalledTimes(1));
    expect(onAnchorComment).toHaveBeenCalledWith({
      kind: "text",
      line_start: 3,
      line_end: 3,
      quote: "First body paragraph",
    });
  });

  it("shows desktop floating pill when drag-selection ends outside article", async () => {
    mockMatchMedia(false);
    renderViewer();

    const paragraph = screen.getByText(/First body paragraph/);
    const article = paragraph.closest("article")!;
    fireEvent.mouseDown(article);

    const textNode = paragraph.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 20);
    range.getBoundingClientRect = () =>
      ({ left: 120, top: 200, width: 140, height: 18, right: 260, bottom: 218, x: 120, y: 200, toJSON: () => ({}) }) as DOMRect;
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));

    // While dragging, desktop pill should stay hidden
    expect(screen.queryByTestId("desktop-selection-comment-pill")).not.toBeInTheDocument();

    // Release mouse outside <article> (window mouseup only)
    fireEvent.mouseUp(window);
    const pill = await screen.findByTestId("desktop-selection-comment-pill");
    expect(pill).toBeInTheDocument();
    expect(pill).toHaveTextContent("Comment (line 3)");
  });
});

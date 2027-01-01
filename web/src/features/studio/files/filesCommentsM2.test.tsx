import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskViewport } from "@/components/ui/ask";
import FilesCommentsPage from "../FilesCommentsPage";

function jsonResp(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Files & Comments Milestone 2 (Chrome compression, context menus, comment Edit/Delete/Quotes)", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("supports whole-file comment (empty anchor {}), quote display, edit, delete, and tab right-click Close Others / Right", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);

    const postedBodies: unknown[] = [];
    const deletedUrls: string[] = [];
    const patchedBodies: unknown[] = [];
    const commentsState = [
      {
        id: "c-1",
        project_id: "p1",
        artifact_path: "a.md",
        artifact_kind: "text",
        anchor: { line_start: 2, line_end: 3, quote: "Selected sentence." },
        artifact_sha256: "abc",
        live_sha256: "abc",
        stale_anchor: false,
        author_role: "human",
        body: "Needs citation",
        severity: "suggestion",
        status: "open",
        created_at: new Date().toISOString(),
        replies: [],
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/comments") && method === "GET") {
        return jsonResp({ comments: commentsState });
      }
      if (url.includes("/comments") && method === "POST") {
        const parsed = JSON.parse(String(init?.body ?? "{}"));
        postedBodies.push(parsed);
        return jsonResp({
          comment: {
            ...parsed,
            id: "c-new",
            project_id: "p1",
            artifact_sha256: "abc",
            live_sha256: "abc",
            stale_anchor: false,
            author_role: "human",
            status: "open",
            created_at: new Date().toISOString(),
            replies: [],
          },
        }, 201);
      }
      if (url.includes("/comments/c-1") && method === "PATCH") {
        const parsed = JSON.parse(String(init?.body ?? "{}"));
        patchedBodies.push(parsed);
        commentsState[0] = { ...commentsState[0], ...parsed };
        return jsonResp({ id: "c-1", ...parsed });
      }
      if (url.includes("/comments/c-1") && method === "DELETE") {
        deletedUrls.push(url);
        commentsState.splice(0, 1);
        return jsonResp({ deleted: "c-1" });
      }
      if (url.includes("/file?path=a.md")) {
        return jsonResp({ path: "a.md", size: 20, content: "# A\nLine 2\nLine 3\n", is_binary: false });
      }
      if (url.includes("/file?path=b.md")) {
        return jsonResp({ path: "b.md", size: 20, content: "# B\n", is_binary: false });
      }
      if (url.includes("/file?path=c.md")) {
        return jsonResp({ path: "c.md", size: 20, content: "# C\n", is_binary: false });
      }
      if (url.endsWith("/files")) {
        return jsonResp({
          files: [
            { path: "a.md", size: 20, is_symlink: false, ext: ".md" },
            { path: "b.md", size: 20, is_symlink: false, ext: ".md" },
            { path: "c.md", size: 20, is_symlink: false, ext: ".md" },
          ],
          directories: [],
          root_path: "/tmp/demo",
        });
      }
      return jsonResp({});
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/projects/demo/files?path=a.md"]}>
          <AskViewport />
          <Routes>
            <Route path="/projects/:slug/files" element={<FilesCommentsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // 1. Existing quoted comment shows line range + blockquote
    expect(await screen.findByText("lines 2–3")).toBeInTheDocument();
    expect(screen.getByText(/Selected sentence\./)).toBeInTheDocument();

    // 2. Whole-file comment posts empty anchor `{}` (no fake line 1)
    fireEvent.change(screen.getByTestId("comment-body-input"), {
      target: { value: "General note" },
    });
    fireEvent.click(screen.getByTestId("comment-submit-btn"));
    await waitFor(() => expect(postedBodies).toHaveLength(1));
    expect((postedBodies[0] as { anchor: Record<string, unknown> }).anchor).toEqual({});

    // 3. Edit existing comment
    const commentCard = document.querySelector<HTMLElement>('[data-comment-id="c-1"]')!;
    fireEvent.click(within(commentCard).getByRole("button", { name: "Edit comment" }));
    fireEvent.change(within(commentCard).getByLabelText("Edit comment body"), {
      target: { value: "Updated citation note" },
    });
    fireEvent.click(within(commentCard).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patchedBodies).toHaveLength(1));
    expect(patchedBodies[0]).toEqual({ body: "Updated citation note", severity: "suggestion" });

    // 4. Delete existing comment (via askToConfirm dialog)
    fireEvent.click(within(commentCard).getByRole("button", { name: "Delete comment" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletedUrls).toHaveLength(1));

    // 5. Open b.md and c.md, right-click a.md tab, click "Close to the Right"
    fireEvent.click(screen.getByRole("treeitem", { name: "b.md" }));
    fireEvent.click(screen.getByRole("treeitem", { name: "c.md" }));
    const aTabBtn = screen.getByRole("button", { name: "a.md" });
    fireEvent.contextMenu(aTabBtn.parentElement!);
    expect(screen.getByRole("menuitem", { name: "Close Others" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Close to the Right" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Close b.md" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Close c.md" })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Close a.md" })).toBeInTheDocument();
  });

  it("persists and isolates open file tabs and active file per project when switching slugs", async () => {
    window.localStorage.clear();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/comments")) return jsonResp({ comments: [] });
      if (url.includes("/projects/alpha/files")) {
        return jsonResp({
          files: [
            { path: "a.md", size: 10, is_symlink: false, ext: ".md" },
            { path: "b.md", size: 10, is_symlink: false, ext: ".md" },
          ],
          directories: [],
          root_path: "/tmp/alpha",
        });
      }
      if (url.includes("/projects/beta/files")) {
        return jsonResp({
          files: [{ path: "x.md", size: 10, is_symlink: false, ext: ".md" }],
          directories: [],
          root_path: "/tmp/beta",
        });
      }
      if (url.includes("/projects/alpha/file?path=a.md")) {
        return jsonResp({ path: "a.md", size: 10, content: "# Alpha A", is_binary: false });
      }
      if (url.includes("/projects/alpha/file?path=b.md")) {
        return jsonResp({ path: "b.md", size: 10, content: "# Alpha B", is_binary: false });
      }
      if (url.includes("/projects/beta/file?path=x.md")) {
        return jsonResp({ path: "x.md", size: 10, content: "# Beta X", is_binary: false });
      }
      return jsonResp({});
    });

    function Switcher() {
      const navigate = useNavigate();
      return (
        <div>
          <button type="button" onClick={() => navigate("/projects/beta/files")}>
            Go Beta
          </button>
          <button type="button" onClick={() => navigate("/projects/alpha/files")}>
            Go Alpha
          </button>
        </div>
      );
    }

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/projects/alpha/files?path=a.md"]}>
          <Switcher />
          <Routes>
            <Route path="/projects/:slug/files" element={<FilesCommentsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Open both a.md and b.md in Alpha (b.md becomes active)
    expect(await screen.findByRole("button", { name: "Close a.md" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("treeitem", { name: "b.md" }));
    expect(await screen.findByRole("button", { name: "Close b.md" })).toBeInTheDocument();

    // Switch to Beta -> only x.md should be open (no Alpha tabs leaked)
    fireEvent.click(screen.getByRole("button", { name: "Go Beta" }));
    expect(await screen.findByRole("button", { name: "Close x.md" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close a.md" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close b.md" })).not.toBeInTheDocument();

    // Switch back to Alpha -> both a.md and b.md are restored, x.md is gone
    fireEvent.click(screen.getByRole("button", { name: "Go Alpha" }));
    expect(await screen.findByRole("button", { name: "Close a.md" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Close b.md" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close x.md" })).not.toBeInTheDocument();
  });

  it("preserves per-file scroll position across hyperlink navigation, ignores same-file links, and resets on tab close", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
    window.localStorage.clear();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/comments")) return jsonResp({ comments: [] });
      if (url.includes("/file?path=a.md")) {
        return jsonResp({
          path: "a.md",
          size: 80,
          content: "# Doc A\n\n[Open B](b.md)\n\n[Self A](a.md)\n",
          is_binary: false,
        });
      }
      if (url.includes("/file?path=b.md")) {
        return jsonResp({
          path: "b.md",
          size: 80,
          content: "# Doc B\n\n[Back to A](a.md)\n",
          is_binary: false,
        });
      }
      if (url.endsWith("/files")) {
        return jsonResp({
          files: [
            { path: "a.md", size: 80, is_symlink: false, ext: ".md" },
            { path: "b.md", size: 80, is_symlink: false, ext: ".md" },
          ],
          directories: [],
          root_path: "/tmp/scroll-demo",
        });
      }
      return jsonResp({});
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/projects/scroll-demo/files?path=a.md"]}>
          <Routes>
            <Route path="/projects/:slug/files" element={<FilesCommentsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const preview = await screen.findByTestId("md-preview-scroll");
    expect(await screen.findByText("Doc A")).toBeInTheDocument();
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));

    // Scroll a.md to 420px
    preview.scrollTop = 420;
    fireEvent.scroll(preview);

    // Click self-link to a.md -> strict no-op, scroll stays 420
    fireEvent.click(screen.getByRole("link", { name: "Self A" }));
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
    expect(preview.scrollTop).toBe(420);

    // Click hyperlink to b.md -> opens b.md in new tab at scrollTop = 0
    fireEvent.click(screen.getByRole("link", { name: "Open B" }));
    expect(await screen.findByText("Doc B")).toBeInTheDocument();
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
    expect(preview.scrollTop).toBe(0);

    // Scroll b.md to 180px
    preview.scrollTop = 180;
    fireEvent.scroll(preview);

    // Switch back to a.md via hyperlink -> restores a.md's scrollTop = 420
    fireEvent.click(screen.getByRole("link", { name: "Back to A" }));
    expect(await screen.findByText("Doc A")).toBeInTheDocument();
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
    expect(preview.scrollTop).toBe(420);

    // Click hyperlink to already-open b.md -> focuses existing tab (no dupes) & restores 180px
    fireEvent.click(screen.getByRole("link", { name: "Open B" }));
    expect(await screen.findByText("Doc B")).toBeInTheDocument();
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
    expect(screen.getAllByRole("button", { name: "Close b.md" })).toHaveLength(1);
    expect(preview.scrollTop).toBe(180);

    // Close b.md and reopen it -> starts fresh at 0
    fireEvent.click(screen.getByRole("button", { name: "Close b.md" }));
    expect(await screen.findByText("Doc A")).toBeInTheDocument();
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
    expect(preview.scrollTop).toBe(420);

    fireEvent.click(screen.getByRole("link", { name: "Open B" }));
    expect(await screen.findByText("Doc B")).toBeInTheDocument();
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
    expect(preview.scrollTop).toBe(0);
  });

  it("does not auto-expand collapsed folders when opening a nested file via hyperlink, but expands on Reveal in Explorer", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
    window.localStorage.clear();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/comments")) return jsonResp({ comments: [] });
      if (url.includes("/file?path=root.md")) {
        return jsonResp({
          path: "root.md",
          size: 60,
          content: "# Root\n\n[Open nested](sub/deep/target.md)\n",
          is_binary: false,
        });
      }
      if (url.includes("/file?path=sub%2Fdeep%2Ftarget.md") || url.includes("/file?path=sub/deep/target.md")) {
        return jsonResp({
          path: "sub/deep/target.md",
          size: 40,
          content: "# Nested Target\n",
          is_binary: false,
        });
      }
      if (url.endsWith("/files")) {
        return jsonResp({
          files: [
            { path: "root.md", size: 60, is_symlink: false, ext: ".md" },
            { path: "sub/deep/target.md", size: 40, is_symlink: false, ext: ".md" },
          ],
          directories: [{ path: "sub" }, { path: "sub/deep" }],
          root_path: "/tmp/no-auto-expand",
        });
      }
      return jsonResp({});
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/projects/no-auto-expand/files?path=root.md"]}>
          <Routes>
            <Route path="/projects/:slug/files" element={<FilesCommentsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText("Root")).toBeInTheDocument();

    // Collapse all folders so `sub` and `sub/deep` start closed
    const subFolder = screen.getByRole("treeitem", { name: /^sub$/i });
    if (subFolder.getAttribute("aria-expanded") === "true") {
      fireEvent.click(subFolder);
    }
    expect(screen.queryByRole("treeitem", { name: /deep/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: /target\.md/i })).not.toBeInTheDocument();

    // Opening nested file via markdown hyperlink must NOT auto-expand folders
    fireEvent.click(screen.getByRole("link", { name: "Open nested" }));
    expect(await screen.findByText("Nested Target")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close target.md" })).toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: /deep/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: /target\.md/i })).not.toBeInTheDocument();

    // Right-clicking the tab and choosing "Reveal in Explorer" MUST expand ancestors
    const targetTabBtn = screen.getByRole("button", { name: "target.md" });
    fireEvent.contextMenu(targetTabBtn.parentElement!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Reveal in Explorer" }));
    expect(await screen.findByRole("treeitem", { name: /target\.md/i })).toBeInTheDocument();
  });
});

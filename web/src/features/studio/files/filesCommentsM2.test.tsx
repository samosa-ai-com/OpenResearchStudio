import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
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
});

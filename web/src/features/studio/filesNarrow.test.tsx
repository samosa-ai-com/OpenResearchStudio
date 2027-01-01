import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import FilesCommentsPage from "./FilesCommentsPage";

function renderFiles(width: number, search = "") {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    const file = { path: "notes.txt", name: "notes.txt", ext: ".txt", size: 5, modified_at: "" };
    const body = url.includes("/comments")
      ? { comments: [] }
      : url.includes("/file?")
        ? { ...file, content: "hello", is_binary: false }
        : url.endsWith("/files")
          ? { files: [file], directories: [], root_path: "/tmp/demo" }
          : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/projects/demo/files${search}`]}>
        <Routes>
          <Route path="/projects/:slug/files" element={<FilesCommentsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const shown = () => screen.getByRole("tab", { selected: true }).textContent;
const pane = (id: string) => document.getElementById(`files-pane-${id}`);

describe("Files & Comments on a small screen", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("starts with the list and goes to the file that is picked", async () => {
    renderFiles(390);
    const list = pane("files") as HTMLElement;
    fireEvent.click(await within(list).findByText("notes.txt"));
    expect(shown()).toBe("notes.txt");
    expect(pane("files")).toHaveClass("hidden");
    expect(pane("file")).not.toHaveClass("hidden");
  });

  it("starts with the file when a link names one", async () => {
    renderFiles(390, "?path=notes.txt");
    await screen.findByRole("tab", { name: "notes.txt" });
    expect(shown()).toBe("notes.txt");
  });

  it("keeps a half-written comment while looking at the file", async () => {
    renderFiles(390, "?path=notes.txt");
    fireEvent.click(await screen.findByRole("tab", { name: "Comments" }));
    fireEvent.change(screen.getByTestId("comment-body-input"), { target: { value: "Check n" } });
    fireEvent.click(screen.getByRole("tab", { name: "notes.txt" }));
    fireEvent.click(screen.getByRole("tab", { name: "Comments" }));
    expect(screen.getByTestId("comment-body-input")).toHaveValue("Check n");
  });

  it("maximizes reading width on 0-comment files and opens comments on demand when there is room", async () => {
    renderFiles(1200);
    await screen.findByRole("heading", { name: "Files & Comments", level: 1 });
    expect(screen.queryByRole("tablist", { name: "What to show" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Project file explorer")).toBeInTheDocument();
    expect(screen.queryByTestId("comment-body-input")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /comments/i }));
    expect(screen.getByTestId("comment-body-input")).toBeInTheDocument();
  });
});

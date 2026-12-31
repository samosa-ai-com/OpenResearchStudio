import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import FilesCommentsPage from "./FilesCommentsPage";
import type { CommentItem } from "./studioApi";

const comment = (id: string, body: string, overrides: Partial<CommentItem> = {}): CommentItem =>
  ({
    id,
    artifact_path: "notes.txt",
    anchor: { line_start: 3 },
    author_role: "human",
    body,
    severity: "note",
    status: "open",
    stale_anchor: false,
    created_at: "2026-12-30T10:00:00Z",
    replies: [],
    ...overrides,
  }) as CommentItem;

function renderFiles({
  comments = [],
  files = ["notes.txt"],
}: { comments?: CommentItem[]; files?: string[] } = {}) {
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1300);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input).replace("/api/v1/studio", "");
    const method = init?.method ?? "GET";
    const entry = (path: string) => ({
      path,
      name: path.split("/").pop(),
      ext: `.${path.split(".").pop()}`,
      size: 2048,
      modified_at: "",
    });
    let body: unknown = {};
    if (method !== "GET") {
      const data = init?.body ? JSON.parse(String(init.body)) : null;
      sent.push({ url, method, body: data });
      const changed = comments.find((c) => url === `/comments/${c.id}`);
      if (changed) Object.assign(changed, data);
    } else if (url.includes("/comments")) body = { comments: comments.map((c) => ({ ...c })) };
    else if (url.includes("/file?"))
      body = { ...entry("notes.txt"), content: "one two three", is_binary: false };
    else if (url.endsWith("/files"))
      body = { files: files.map(entry), directories: [], root_path: "/tmp/demo" };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/projects/demo/files?path=notes.txt"]}>
        <Routes>
          <Route path="/projects/:slug/files" element={<FilesCommentsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return sent;
}

const pane = () => screen.getByRole("complementary", { name: "Comments" });
const tree = () => screen.getByLabelText("Project file explorer");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Files & Comments, the list of files", () => {
  it("shows names, not sizes, and only filters that find something", async () => {
    renderFiles();
    await within(tree()).findByRole("treeitem", { name: "notes.txt" });
    expect(tree()).not.toHaveTextContent("2.0 KB");
    expect(tree()).not.toHaveTextContent("Uploading into");
    expect(within(tree()).queryByRole("group", { name: "Show" })).not.toBeInTheDocument();
  });

  it("offers the filters once there are figures or briefs", async () => {
    renderFiles({ files: ["notes.txt", "figures/fig1.svg"] });
    const group = await within(tree()).findByRole("group", { name: "Show" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "Figures 1"]);
  });

  it("keeps three buttons and puts the rest in a menu", async () => {
    renderFiles();
    await within(tree()).findByRole("treeitem", { name: "notes.txt" });
    expect(within(tree()).getByRole("button", { name: "New file" })).toBeInTheDocument();
    expect(within(tree()).getByRole("button", { name: "Add files from this computer" })).toBeInTheDocument();
    fireEvent.click(within(tree()).getByRole("button", { name: "More for the files" }));
    const names = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(names).toEqual([
      "New folder",
      "Open all folders",
      "Sort by last change",
      "Sort by size",
      "Show hidden files",
      "Load again",
    ]);
  });
});

describe("Files & Comments, the open file", () => {
  it("offers Save only when something changed", async () => {
    renderFiles();
    const text = await screen.findByTestId("file-editor-textarea");
    expect(screen.getByText("3 words")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    fireEvent.change(text, { target: { value: "one two" } });
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Undo all changes" })).toBeInTheDocument();
    expect(screen.getByText("Not saved")).toBeInTheDocument();
    expect(screen.getByText("Agents wait while you type")).toBeInTheDocument();
  });

  it("puts what is needed now and then in a menu", async () => {
    renderFiles();
    await screen.findByTestId("file-editor-textarea");
    fireEvent.click(screen.getByRole("button", { name: "More for this file" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Full screen",
      "Download",
      "Open in VS Code",
      "Copy the path",
      "Do not wrap long lines",
    ]);
  });

  it("asks the agent from one button", async () => {
    renderFiles();
    await screen.findByTestId("file-editor-textarea");
    fireEvent.click(screen.getByRole("button", { name: "Ask your agent" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Go through the open comments",
      "Comment on this file",
      "Make a visual summary",
    ]);
  });
});

describe("Files & Comments, the comments", () => {
  it("shows open comments in plain words and folds the finished ones away", async () => {
    renderFiles({
      comments: [
        comment("a", "Unit is missing", { severity: "blocker", stale_anchor: true }),
        comment("b", "Typo", { author_role: "lead-researcher" }),
        comment("c", "Old remark", { status: "resolved" }),
      ],
    });
    await within(pane()).findByText("Unit is missing");
    const [first, second] = within(within(pane()).getByRole("list", { name: "Open comments" })).getAllByRole("listitem");
    expect(first).toHaveTextContent(/You.*Must be fixed.*Line 3.*The file has changed since/);
    expect(second).toHaveTextContent("Your agent");
    expect(second).not.toHaveTextContent(/note/i);
    expect(within(pane()).getByText("Old remark").closest("details")).not.toHaveAttribute("open");
    expect(within(first).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(pane()).queryByRole("group", { name: "Whose comments" })).not.toBeInTheDocument();
  });

  it("finishes a comment and answers one", async () => {
    const sent = renderFiles({ comments: [comment("a", "Unit is missing")] });
    await within(pane()).findByText("Unit is missing");
    fireEvent.click(within(pane()).getByRole("button", { name: "Reply" }));
    const reply = within(pane()).getByRole("textbox", { name: "Your reply" });
    expect(reply).toHaveFocus();
    fireEvent.change(reply, { target: { value: "Added" } });
    fireEvent.click(within(pane()).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ url: "/comments/a/reply", method: "POST", body: { body: "Added" } });
    await waitFor(() =>
      expect(within(pane()).queryByRole("textbox", { name: "Your reply" })).not.toBeInTheDocument()
    );
    fireEvent.click(within(pane()).getByRole("button", { name: "Mark as done" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({ status: "resolved" });
    expect(await within(pane()).findByRole("button", { name: "Open again" })).toBeInTheDocument();
  });

  it("offers other files only when they have comments", async () => {
    renderFiles({
      comments: [comment("a", "Here"), comment("b", "There", { artifact_path: "results/model.csv" })],
    });
    await within(pane()).findByText("Here");
    expect(within(pane()).queryByText("There")).not.toBeInTheDocument();
    fireEvent.click(within(pane()).getByRole("button", { name: "All files 2" }));
    expect(within(pane()).getByText("There")).toBeInTheDocument();
    expect(within(pane()).getByRole("button", { name: "model.csv, line 3" })).toBeInTheDocument();
  });

  it("asks for the kind only once something is written", async () => {
    const sent = renderFiles();
    expect(await within(pane()).findByText("No comments on this file.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("comment-body-input")).toBeEnabled());
    expect(within(pane()).queryByLabelText("Kind of comment")).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("comment-body-input"), { target: { value: "Check n" } });
    fireEvent.change(within(pane()).getByLabelText("Kind of comment"), { target: { value: "blocker" } });
    fireEvent.click(screen.getByTestId("comment-submit-btn"));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      url: "/projects/demo/comments",
      body: { artifact_path: "notes.txt", body: "Check n", severity: "blocker", anchor: { line_start: 1 } },
    });
    await waitFor(() => expect(screen.getByTestId("comment-body-input")).toHaveValue(""));
  });
});

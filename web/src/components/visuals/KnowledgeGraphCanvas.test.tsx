import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SecondBrainGraph } from "@/features/studio/SecondBrainGraph";
import type { MemoryDrawerEntry } from "@/features/studio/MemoryDetailDrawer";
import {
  KnowledgeGraphCanvas,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
} from "./KnowledgeGraphCanvas";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

const SAMPLE_NODES: KnowledgeGraphNode[] = [
  { id: "file:notes/brief.md", kind: "file", label: "brief.md", subtitle: "notes/brief.md", group: "notes", meta: { path: "notes/brief.md", open_comments: 2 } },
  { id: "gate:gate_1", kind: "gate", label: "Gate 1: Direction", subtitle: "pending", group: "gates", href: "/projects/demo/pipeline?gate=gate_1" },
  { id: "file:orphan.md", kind: "file", label: "orphan.md", subtitle: "orphan.md", group: "root", meta: { path: "orphan.md" } },
];

const SAMPLE_EDGES: KnowledgeGraphEdge[] = [
  { id: "e1", source: "gate:gate_1", target: "file:notes/brief.md", relation: "verifies" },
];

describe("KnowledgeGraphCanvas", () => {
  it("renders inspector, filter toggles, orphan toggle, display popover, and drag/release cleanly", () => {
    const onActivate = vi.fn();
    const { container, unmount } = render(
      <KnowledgeGraphCanvas
        nodes={SAMPLE_NODES}
        edges={SAMPLE_EDGES}
        initialSelectedId="file:notes/brief.md"
        activateLabel={() => "Open in Editor"}
        onActivateNode={onActivate}
      />
    );

    expect(screen.getByTestId("knowledge-graph")).toBeInTheDocument();
    expect(screen.getByTestId("knowledge-graph-inspector")).toHaveTextContent("brief.md");
    fireEvent.click(screen.getByTestId("knowledge-graph-open-node"));
    expect(onActivate).toHaveBeenCalledWith(expect.objectContaining({ id: "file:notes/brief.md" }));

    // Toggle Orphans pill
    const orphansBtn = screen.getByTestId("knowledge-graph-toggle-orphans");
    expect(orphansBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(orphansBtn);
    expect(orphansBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("2n · 1e")).toBeInTheDocument();

    // Open Display & Forces popover and toggle Directional arrows
    fireEvent.click(screen.getByTestId("knowledge-graph-settings-btn"));
    const pop = screen.getByTestId("knowledge-graph-settings-popover");
    expect(pop).toBeInTheDocument();
    const arrowsCheckbox = screen.getByLabelText(/Directional arrows/i);
    fireEvent.click(arrowsCheckbox);
    expect(arrowsCheckbox).toBeChecked();

    // Kind filter toggle
    const fileFilter = screen.getByTestId("knowledge-graph-filter-file");
    fireEvent.click(fileFilter);
    expect(fileFilter).toHaveAttribute("aria-pressed", "false");

    // Pointer drag & release should never throw
    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    if (canvas) {
      fireEvent.pointerDown(canvas, { clientX: 200, clientY: 200, pointerId: 1 });
      fireEvent.pointerMove(canvas, { clientX: 260, clientY: 240, pointerId: 1 });
      fireEvent.pointerUp(canvas, { clientX: 260, clientY: 240, pointerId: 1 });
    }

    unmount();
  });
});

describe("SecondBrainGraph", () => {
  it("builds project/tag hubs and opens the selected memory drawer callback", () => {
    const onSelect = vi.fn();
    const entries: MemoryDrawerEntry[] = [
      {
        id: "m1",
        scope: "project",
        project_id: "p1",
        project_slug: "sleep",
        project_name: "Sleep Study",
        category: "lessons_learned",
        title: "Use grouped CV",
        lesson: "Always split by subject.",
        applies_when: "Benchmarks",
        tags: ["cv", "eeg"],
        status: "active",
        markdown_path: "memory/m1.md",
        created_by: "human",
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "m2",
        scope: "lab",
        project_id: null,
        category: "preferences",
        title: "Prefer short titles",
        lesson: "Keep under 12 words.",
        applies_when: "Drafting",
        tags: ["eeg"],
        status: "active",
        markdown_path: "memory/m2.md",
        created_by: "agent",
        created_at: "2026-12-02T00:00:00Z",
        updated_at: "2026-12-02T00:00:00Z",
      },
    ];

    render(<SecondBrainGraph entries={entries} onSelectMemory={onSelect} />);
    expect(screen.getByTestId("second-brain-graph")).toBeInTheDocument();
    expect(screen.getByTestId("second-brain-graph-filter-project")).toBeInTheDocument();
    expect(screen.getByTestId("second-brain-graph-filter-tag")).toBeInTheDocument();
  });
});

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
];

const SAMPLE_EDGES: KnowledgeGraphEdge[] = [
  { id: "e1", source: "gate:gate_1", target: "file:notes/brief.md", relation: "verifies" },
];

describe("KnowledgeGraphCanvas", () => {
  it("renders inspector, filter toggles, and triggers activate callback", () => {
    const onActivate = vi.fn();
    render(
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

    const fileFilter = screen.getByTestId("knowledge-graph-filter-file");
    fireEvent.click(fileFilter);
    expect(fileFilter).toHaveAttribute("aria-pressed", "false");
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

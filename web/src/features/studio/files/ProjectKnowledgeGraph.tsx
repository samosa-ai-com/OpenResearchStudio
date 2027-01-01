import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { Skeleton } from "@/components/ui/skeleton";
import {
  KnowledgeGraphCanvas,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
} from "@/components/visuals/KnowledgeGraphCanvas";
import { studioApi } from "../studioApi";

interface ProjectGraphResponse {
  project: { id: string; slug: string; name: string };
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  stats: {
    node_count: number;
    edge_count: number;
    by_kind: Record<string, number>;
  };
}

export interface ProjectKnowledgeGraphProps {
  slug: string;
  selectedPath?: string;
  onOpenFile: (relPath: string) => void;
}

/**
 * Project Knowledge Graph mounted inside the File Viewer's Graph mode,
 * showing files, gates, datasets, papers, analysis runs, and second-brain memories together.
 */
export function ProjectKnowledgeGraph({
  slug,
  selectedPath,
  onOpenFile,
}: ProjectKnowledgeGraphProps) {
  const navigate = useNavigate();

  const graphQ = useQuery({
    queryKey: ["studio", "project-graph", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<ProjectGraphResponse>(`/projects/${encodeURIComponent(slug)}/graph`),
    staleTime: 20_000,
  });

  if (graphQ.isPending) {
    return (
      <div className="flex flex-1 flex-col gap-3 p-4" aria-busy="true">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-full min-h-[380px] w-full" />
      </div>
    );
  }

  if (graphQ.isError) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md">
          <QueryErrorState
            title="Could not build project knowledge graph"
            error={graphQ.error}
            onRetry={() => void graphQ.refetch()}
          />
        </div>
      </div>
    );
  }

  const data = graphQ.data;
  const initialSelectedId = selectedPath ? `file:${selectedPath}` : null;

  return (
    <KnowledgeGraphCanvas
      testId="project-knowledge-graph"
      nodes={data.nodes}
      edges={data.edges}
      initialSelectedId={initialSelectedId}
      activeLabel={data.project.name}
      emptyMessage="No files or linked entities match the current filter."
      className="h-full rounded-none border-0"
      feedbackSurface="knowledge_graph"
      activateLabel={(node) => {
        if (node.kind === "file") return "Open in Editor";
        if (node.kind === "gate") return "Open Gate";
        if (node.kind === "paper") return "Open Literature";
        if (node.kind === "dataset") return "Open Data";
        if (node.kind === "memory") return "Open Memory";
        return "Open in Pipeline";
      }}
      onActivateNode={(node) => {
        if (node.kind === "file" && typeof node.meta?.path === "string") {
          onOpenFile(node.meta.path);
          return;
        }
        if (node.href) {
          navigate(node.href);
        }
      }}
    />
  );
}

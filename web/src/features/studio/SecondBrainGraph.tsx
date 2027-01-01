import { useMemo } from "react";
import {
  KnowledgeGraphCanvas,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
} from "@/components/visuals/KnowledgeGraphCanvas";
import type { MemoryDrawerEntry } from "./MemoryDetailDrawer";

export interface SecondBrainGraphProps {
  entries: MemoryDrawerEntry[];
  isProjectMode?: boolean;
  onSelectMemory: (entry: MemoryDrawerEntry) => void;
  className?: string;
}

/**
 * Interactive Second-Brain Knowledge Graph built on top of KnowledgeGraphCanvas.
 * Connects memory entries through project hubs, lab-wide hub, and shared tag hubs.
 */
export function SecondBrainGraph({
  entries,
  isProjectMode = false,
  onSelectMemory,
  className,
}: SecondBrainGraphProps) {
  const { nodes, edges, entryById } = useMemo(() => {
    const outNodes: KnowledgeGraphNode[] = [];
    const outEdges: KnowledgeGraphEdge[] = [];
    const addedIds = new Set<string>();
    const map = new Map<string, MemoryDrawerEntry>();

    const addNode = (node: KnowledgeGraphNode) => {
      if (addedIds.has(node.id)) return;
      addedIds.add(node.id);
      outNodes.push(node);
    };

    const projectCounts = new Map<string, { name: string; count: number }>();
    let labCount = 0;
    const tagCounts = new Map<string, string[]>();

    for (const entry of entries) {
      const mid = `memory:${entry.id}`;
      map.set(mid, entry);
      addNode({
        id: mid,
        kind: "memory",
        label: entry.title,
        subtitle: `${entry.scope} · ${entry.category.replace(/_/g, " ")} · ${entry.status}`,
        group: entry.project_slug || entry.scope || "lab",
        meta: {
          entryId: entry.id,
          category: entry.category,
          scope: entry.scope,
          status: entry.status,
          lesson: entry.lesson,
        },
      });

      if (entry.scope === "project" && entry.project_id) {
        const cur = projectCounts.get(entry.project_id);
        if (cur) cur.count += 1;
        else {
          projectCounts.set(entry.project_id, {
            name: entry.project_name || entry.project_slug || "Project",
            count: 1,
          });
        }
      } else {
        labCount += 1;
      }

      const tags = Array.isArray(entry.tags)
        ? entry.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
        : [];
      for (const t of tags) {
        const arr = tagCounts.get(t) ?? [];
        arr.push(mid);
        tagCounts.set(t, arr);
      }
    }

    // Add project hubs & general lab hub (skip redundant single hub inside locked project view)
    const showHubs = !isProjectMode || (projectCounts.size > 0 && labCount > 0);
    if (showHubs) {
      for (const [pid, info] of projectCounts.entries()) {
        const hid = `project:${pid}`;
        addNode({
          id: hid,
          kind: "project",
          label: info.name.split(":", 1)[0].trim() || info.name,
          subtitle: `${info.count} project memor${info.count === 1 ? "y" : "ies"}`,
          group: "hubs",
        });
      }
      if (labCount > 0) {
        addNode({
          id: "project:lab-general",
          kind: "project",
          label: "General · Lab-Wide",
          subtitle: `${labCount} shared memor${labCount === 1 ? "y" : "ies"}`,
          group: "hubs",
        });
      }
      for (const entry of entries) {
        const mid = `memory:${entry.id}`;
        const target =
          entry.scope === "project" && entry.project_id
            ? `project:${entry.project_id}`
            : "project:lab-general";
        if (addedIds.has(target)) {
          outEdges.push({
            id: `${mid}->${target}:belongs_to`,
            source: mid,
            target,
            relation: "belongs_to",
            weight: 1.2,
          });
        }
      }
    }

    // Add shared tag hubs (prefer tags linking 2+ memories, up to 24 tags)
    const topTags = Array.from(tagCounts.entries())
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .filter(([, mids], idx) => mids.length >= 2 || (idx < 12 && tagCounts.size <= 16))
      .slice(0, 24);

    for (const [tag, mids] of topTags) {
      const tid = `tag:${tag}`;
      addNode({
        id: tid,
        kind: "tag",
        label: `#${tag}`,
        subtitle: `${mids.length} linked memor${mids.length === 1 ? "y" : "ies"}`,
        group: "tags",
      });
      for (const mid of mids) {
        outEdges.push({
          id: `${mid}->${tid}:tagged`,
          source: mid,
          target: tid,
          relation: "tagged",
          weight: 0.9,
        });
      }
    }

    // If few tag edges exist, link same-category memories softly so clusters still appear
    if (topTags.length < 3) {
      const byCat = new Map<string, string[]>();
      for (const entry of entries) {
        const arr = byCat.get(entry.category) ?? [];
        arr.push(`memory:${entry.id}`);
        byCat.set(entry.category, arr);
      }
      for (const [cat, mids] of byCat.entries()) {
        for (let i = 1; i < Math.min(mids.length, 16); i++) {
          outEdges.push({
            id: `${mids[i - 1]}->${mids[i]}:${cat}`,
            source: mids[i - 1],
            target: mids[i],
            relation: "same_category",
            weight: 0.55,
          });
        }
      }
    }

    return { nodes: outNodes, edges: outEdges, entryById: map };
  }, [entries, isProjectMode]);

  return (
    <KnowledgeGraphCanvas
      testId="second-brain-graph"
      nodes={nodes}
      edges={edges}
      emptyMessage="No memories match the current filter to build the knowledge graph."
      className={className ?? "h-[540px]"}
      activateLabel={(node) => (node.kind === "memory" ? "Open Full Memory" : "Inspect Hub")}
      onActivateNode={(node) => {
        if (node.kind === "memory") {
          const entry = entryById.get(node.id);
          if (entry) onSelectMemory(entry);
        }
      }}
    />
  );
}

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Plus, Trash2 } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { selectClass } from "../pipeline/Field";
import { studioApi } from "../studioApi";
import { MEMORY_CATEGORIES } from "./memory";
import { MemoryForm } from "./MemoryForm";
import { useDebounced } from "./hooks";
import { Empty, LoadError, SearchBox, TextButton } from "@/components/ui/listParts";
import type { MemoryResponse, MemoryRow } from "./types";

/** Up to this many entries are quicker to read through than to filter. */
const EASY_TO_SCAN = 5;
const NO_FILTERS = {
  query: "",
  scope: "all",
  category: "all",
  status: "all",
  author: "all",
  sort: "newest",
};
type Filters = typeof NO_FILTERS;

const GROUPS = [
  { status: "proposed", title: "Waiting for your approval" },
  { status: "active", title: "In use" },
  { status: "archived", title: "Archived" },
];

const FILTERS: Array<[key: keyof Filters, label: string, options: Array<[string, string]>]> = [
  [
    "scope",
    "Filter memory by where it is used",
    [
      ["all", "Used anywhere"],
      ["lab", "All projects"],
      ["project", "One project"],
    ],
  ],
  [
    "category",
    "Filter memory by kind",
    [["all", "Every kind"], ...MEMORY_CATEGORIES.map((c): [string, string] => [c.value, c.label])],
  ],
  [
    "status",
    "Filter memory by status",
    [
      ["all", "Any status"],
      ["proposed", "To approve"],
      ["active", "In use"],
      ["archived", "Archived"],
    ],
  ],
  [
    "author",
    "Filter memory by author",
    [
      ["all", "Any author"],
      ["agent", "Agents"],
      ["human", "You"],
    ],
  ],
  [
    "sort",
    "Sort memory",
    [
      ["newest", "Newest first"],
      ["oldest", "Oldest first"],
      ["title_asc", "Title A to Z"],
    ],
  ],
];

function Entry({ entry: m }: { entry: MemoryRow }) {
  const qc = useQueryClient();
  const [whole, setWhole] = useState(false);
  const isLong = m.lesson.length > 220 || m.lesson.split("\n").length > 3;
  const reload = () => void qc.invalidateQueries({ queryKey: ["studio", "memory"] });
  const onError = (e: Error) => pushToast(e.message, "destructive");

  const statusM = useMutation({
    mutationFn: (status: "active" | "archived") =>
      studioApi.patch(`/memory/${encodeURIComponent(m.id)}`, { status }),
    onSuccess: (_, status) => {
      reload();
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      pushToast(status === "active" ? "Agents can use it now" : "Archived");
    },
    onError,
  });
  const deleteM = useMutation({
    mutationFn: () => studioApi.del(`/memory/${encodeURIComponent(m.id)}`),
    onSuccess: () => {
      reload();
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      pushToast("Deleted from memory");
    },
    onError,
  });
  const askToDelete = async () => {
    const sure = await askToConfirm({
      title: `Delete "${m.title}"?`,
      body: "This cannot be undone. Archive it to keep it out of use.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (sure) deleteM.mutate();
  };

  const kind = MEMORY_CATEGORIES.find((c) => c.value === m.category)?.label;
  const date = new Date(m.updated_at || m.created_at);
  const move =
    m.status === "active"
      ? { label: "Archive", Icon: Archive, to: "archived" as const }
      : m.status === "archived"
        ? { label: "Use again", Icon: ArchiveRestore, to: "active" as const }
        : null;

  return (
    <li className="flex items-start gap-4 py-4">
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="text-base font-medium text-foreground">{m.title}</h3>
        <p
          className={cn(
            "max-w-[72ch] whitespace-pre-wrap break-words text-sm text-muted-foreground",
            isLong && !whole && "line-clamp-3"
          )}
        >
          {m.lesson}
        </p>
        {isLong && (
          <button
            type="button"
            aria-expanded={whole}
            onClick={() => setWhole((was) => !was)}
            className="rounded-sm text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {whole ? "Show less" : "Show all"}
          </button>
        )}
        {m.applies_when && (
          <p className="max-w-[72ch] text-sm text-muted-foreground">
            <span className="font-medium text-foreground">When:</span> {m.applies_when}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-2">
          {m.created_by !== "human" && <Tag>From {m.created_by}</Tag>}
          {m.scope !== "lab" && <Tag>One project</Tag>}
          {m.category !== "lessons_learned" && kind && <Tag>{kind}</Tag>}
          {m.tags.length > 0 && <Tag>{m.tags.map((tag) => `#${tag}`).join(" ")}</Tag>}
          {!Number.isNaN(date.getTime()) && (
            <Tag title={date.toLocaleString()}>
              {date.toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })}
            </Tag>
          )}
        </div>
      </div>
      {m.status === "proposed" && (
        <Button
          type="button"
          size="sm"
          disabled={statusM.isPending}
          onClick={() => statusM.mutate("active")}
        >
          Approve
        </Button>
      )}
      <ActionsMenu
        label={`Actions for ${m.title}`}
        actions={[
          ...(move
            ? [
                {
                  label: move.label,
                  Icon: move.Icon,
                  disabled: statusM.isPending,
                  onSelect: () => statusM.mutate(move.to),
                },
              ]
            : []),
          {
            label: "Delete…",
            Icon: Trash2,
            danger: true,
            disabled: deleteM.isPending,
            onSelect: () => void askToDelete(),
          },
        ]}
      />
    </li>
  );
}

export function MemoryTab() {
  const [adding, setAdding] = useState(false);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const query = useDebounced(filters.query.trim());
  const search = useMemo(() => {
    const params = new URLSearchParams({
      scope: filters.scope,
      status: filters.status,
      author: filters.author,
      sort: filters.sort,
      include_proposed: "true",
      limit: "100",
    });
    if (query) params.set("query", query);
    if (filters.category !== "all") params.set("category", filters.category);
    return params.toString();
  }, [query, filters]);

  const memoryQ = useQuery({
    queryKey: ["studio", "memory", search],
    queryFn: () => studioApi.get<MemoryResponse>(`/memory?${search}`),
    placeholderData: (prev) => prev,
  });
  const entries = memoryQ.data?.entries ?? [];
  const total = memoryQ.data?.counts.total ?? 0;
  const filtering = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  const groups = GROUPS.map((group) => ({
    ...group,
    entries: entries.filter((m) => m.status === group.status),
  })).filter((group) => group.entries.length > 0);

  return (
    <div role="tabpanel" aria-label="Memory" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[60ch] text-sm text-muted-foreground">
          What agents remember between projects. What they suggest waits for your approval.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton prompt={agentPrompts.recordMemory()} label="Ask Agent to Record" />
          <Button type="button" aria-expanded={adding} onClick={() => setAdding((was) => !was)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add
          </Button>
        </div>
      </div>

      {adding && <MemoryForm onClose={() => setAdding(false)} />}

      {(total > EASY_TO_SCAN || filtering) && (
        <div className="flex flex-wrap items-center gap-2.5">
          <SearchBox
            label="Search memory"
            value={filters.query}
            onChange={(value) => setFilters({ ...filters, query: value })}
          />
          {FILTERS.map(([key, label, options]) => (
            <select
              key={key}
              aria-label={label}
              value={filters[key]}
              onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}
              className={cn(selectClass, "w-auto")}
            >
              {options.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          ))}
          {filtering && (
            <TextButton onClick={() => setFilters(NO_FILTERS)}>Clear filters</TextButton>
          )}
        </div>
      )}

      {memoryQ.isPending ? (
        <div className="h-40 animate-pulse rounded-md bg-muted/30" aria-busy="true" />
      ) : memoryQ.isError ? (
        <LoadError what="the memory" error={memoryQ.error} onRetry={() => void memoryQ.refetch()} />
      ) : entries.length === 0 ? (
        <Empty title={filtering ? "Nothing matches" : "Nothing remembered yet"} />
      ) : (
        groups.map((group) => (
          <section key={group.status} aria-label={group.title}>
            {(groups.length > 1 || group.status !== "active") && (
              <h2 className="pb-2 text-sm font-medium text-muted-foreground">{group.title}</h2>
            )}
            <ul className="divide-y divide-border border-y border-border">
              {group.entries.map((entry) => (
                <Entry key={entry.id} entry={entry} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

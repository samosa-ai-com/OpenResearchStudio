import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Languages, Library, SlidersHorizontal, UserX } from "lucide-react";
import { ActionsMenu, type MenuAction } from "@/components/ui/ActionsMenu";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { pushToast } from "@/components/ui/toast";
import { plural } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { selectClass } from "../pipeline/Field";
import { studioApi } from "../studioApi";
import { useDebounced, useFieldName } from "./hooks";
import { Empty, LoadError, SearchBox, TextButton } from "@/components/ui/listParts";
import { SkillList, SkillListSkeleton } from "./SkillList";
import type { SkillCounts, SkillsResponse } from "./types";

const PAGE_SIZE = 25;
const NO_FILTERS = {
  query: "",
  domain: "all",
  category: "all",
  language: "en",
  enabled: "all",
  sort: "precedence",
};
type Filters = typeof NO_FILTERS;
const HIDDEN_FILTERS = ["category", "language", "sort"] as const;

/** Each of these replaces which skills are on, for hundreds of skills at once. */
const SETUPS = [
  { preset: "biomedical_core", label: "Only biomedical" },
  { preset: "mathematics_core", label: "Only mathematics" },
  { preset: "cs_ai_core", label: "Only computer science & AI" },
  { preset: "physics_engineering_core", label: "Only physics & engineering" },
  { preset: "english_only", label: "Everything in English" },
];

interface BulkChange {
  preset?: string;
  skill_ids?: string[];
  enabled?: boolean;
}

export function SkillsTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const fieldName = useFieldName();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [page, setPage] = useState(0);
  const [moreFilters, setMoreFilters] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);

  const goTo = (next: number) => {
    setPage(next);
    setSelected((was) => was && new Set());
  };
  const change = (patch: Partial<Filters>) => {
    setFilters((was) => ({ ...was, ...patch }));
    goTo(0);
  };

  const query = useDebounced(filters.query.trim());
  const search = useMemo(() => {
    const params = new URLSearchParams({
      language: filters.language,
      enabled_filter: filters.enabled,
      sort: filters.sort,
      limit: String(PAGE_SIZE),
      offset: String(page * PAGE_SIZE),
    });
    if (query) params.set("query", query);
    if (filters.domain !== "all") params.set("domain", filters.domain);
    if (filters.category !== "all") params.set("category", filters.category);
    return params.toString();
  }, [query, filters, page]);

  const skillsQ = useQuery({
    queryKey: ["studio", "skills", search],
    queryFn: () => studioApi.get<SkillsResponse>(`/skills?${search}`),
    placeholderData: (prev) => prev,
  });
  const skills = skillsQ.data?.skills ?? [];
  const total = skillsQ.data?.total ?? 0;
  const facets = skillsQ.data?.facets;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Turning skills off while only the ones that are on are listed can empty the last page.
  useEffect(() => {
    if (!skillsQ.isFetching && page >= pages) setPage(pages - 1);
  }, [page, pages, skillsQ.isFetching]);

  const bulkM = useMutation({
    mutationFn: (body: BulkChange) =>
      studioApi.post<{ updated_count: number; counts: SkillCounts }>("/skills/bulk-toggle", body),
    onSuccess: (res) => {
      setSelected(null);
      for (const key of ["skills", "custom-skills", "skill-detail"]) {
        void qc.invalidateQueries({ queryKey: ["studio", key] });
      }
      pushToast(`Changed ${plural(res.updated_count, "skill")}. ${res.counts.enabled} are on now.`);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const setUp = async (preset: string, label: string) => {
    const sure = await askToConfirm({
      title: `${label}?`,
      body: "This changes many skills at once and replaces what you turned on or off yourself.",
      confirmLabel: "Change skills",
    });
    if (sure) bulkM.mutate({ preset });
  };

  const actions: MenuAction[] = [
    ...SETUPS.map(({ preset, label }) => ({
      label,
      Icon: Library,
      disabled: bulkM.isPending,
      onSelect: () => void setUp(preset, label),
    })),
    {
      label: "Turn off generic personas",
      Icon: UserX,
      disabled: bulkM.isPending,
      onSelect: () => bulkM.mutate({ preset: "disable_personas" }),
    },
    {
      label: "Turn off other languages",
      Icon: Languages,
      disabled: bulkM.isPending,
      onSelect: () => bulkM.mutate({ preset: "disable_non_english" }),
    },
    {
      label: "Choose your fields",
      Icon: SlidersHorizontal,
      onSelect: () => navigate("/settings?tab=defaults"),
    },
  ];

  const filtering = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
  const hiddenInUse = HIDDEN_FILTERS.filter((key) => filters[key] !== NO_FILTERS[key]).length;
  const allPicked = skills.length > 0 && skills.every((s) => selected?.has(s.id));

  const select = (
    key: keyof Filters,
    label: string,
    options: Array<[value: string, text: string]>
  ) => (
    <select
      aria-label={label}
      value={filters[key]}
      onChange={(e) => change({ [key]: e.target.value })}
      className={cn(selectClass, "w-auto max-w-full")}
    >
      {options.map(([value, text]) => (
        <option key={value} value={value}>
          {text}
        </option>
      ))}
    </select>
  );

  return (
    <div role="tabpanel" aria-label="Skills" className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchBox
          label="Search skills"
          value={filters.query}
          onChange={(value) => change({ query: value })}
          testId="skills-search-input"
        />
        {select("domain", "Filter by field", [
          ["all", "All fields"],
          ...(facets?.domains ?? []).map((f): [string, string] => [
            f.value,
            `${fieldName(f.value)} (${f.count})`,
          ]),
        ])}
        {select("enabled", "Show skills that are on or off", [
          ["all", "On and off"],
          ["enabled", "Only on"],
          ["disabled", "Only off"],
        ])}
        <TextButton
          aria-expanded={moreFilters}
          onClick={() => setMoreFilters((was) => !was)}
        >
          {moreFilters ? "Fewer filters" : "More filters"}
          {!moreFilters && hiddenInUse > 0 && ` (${hiddenInUse})`}
        </TextButton>
        <div className="flex items-center gap-2 md:ml-auto">
          <ActionsMenu label="Quick setup" text="Quick setup" actions={actions} />
          <AgentPromptButton prompt={agentPrompts.curateSkills()} label="Ask Agent to Curate" />
        </div>
        {moreFilters && (
          <div className="flex w-full flex-wrap items-center gap-2.5">
            {select("category", "Filter by category", [
              ["all", "All categories"],
              ...(facets?.categories ?? []).map((f): [string, string] => [
                f.value,
                `${fieldName(f.value)} (${f.count})`,
              ]),
            ])}
            {select("language", "Filter by language", [
              ["en", "In English"],
              ["all", "All languages"],
              ["non_en", "Not in English"],
              ["zh", "Chinese"],
            ])}
            {select("sort", "Sort skills", [
              ["precedence", "Recommended first"],
              ["name_asc", "Name A to Z"],
              ["name_desc", "Name Z to A"],
              ["domain", "By field"],
              ["enabled", "On first"],
            ])}
          </div>
        )}
      </div>

      {selected ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-primary/10 px-3 py-2 text-sm">
          <label className="mr-2 flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={allPicked}
              onChange={() => setSelected(new Set(allPicked ? [] : skills.map((s) => s.id)))}
              className="h-4 w-4 accent-primary"
            />
            All on this page
          </label>
          <span role="status" className="mr-auto tabular-nums text-muted-foreground">
            {selected.size} selected
          </span>
          {[
            { label: "Turn on", enabled: true },
            { label: "Turn off", enabled: false },
          ].map(({ label, enabled }) => (
            <Button
              key={label}
              type="button"
              variant="outline"
              size="sm"
              disabled={selected.size === 0 || bulkM.isPending}
              onClick={() => bulkM.mutate({ skill_ids: [...selected], enabled })}
            >
              {label}
            </Button>
          ))}
          <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(null)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex min-h-8 items-center gap-3 text-sm text-muted-foreground">
          <span role="status" className="tabular-nums">
            {skillsQ.isPending ? "Loading skills" : plural(total, "skill")}
          </span>
          {filtering && (
            <TextButton onClick={() => change(NO_FILTERS)}>Clear filters</TextButton>
          )}
          {skills.length > 0 && (
            <TextButton className="ml-auto" onClick={() => setSelected(new Set())}>
              Select several
            </TextButton>
          )}
        </div>
      )}

      {skillsQ.isPending ? (
        <SkillListSkeleton />
      ) : skillsQ.isError ? (
        <LoadError what="the skills" error={skillsQ.error} onRetry={() => void skillsQ.refetch()} />
      ) : skills.length === 0 ? (
        <Empty title="No skill matches">
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => change(NO_FILTERS)}>
              Clear filters
            </Button>
            {filters.language === "en" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => change({ language: "all" })}
              >
                Look in all languages
              </Button>
            )}
          </div>
        </Empty>
      ) : (
        <SkillList
          skills={skills}
          selection={
            selected
              ? {
                  ids: selected,
                  toggle: (id) => {
                    const next = new Set(selected);
                    if (!next.delete(id)) next.add(id);
                    setSelected(next);
                  },
                }
              : undefined
          }
        />
      )}

      {pages > 1 && (
        <nav aria-label="Pages of skills" className="flex items-center justify-end gap-3 text-sm">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page === 0}
            onClick={() => goTo(page - 1)}
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Previous
          </Button>
          <span className="tabular-nums text-muted-foreground">
            Page {page + 1} of {pages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page + 1 >= pages}
            onClick={() => goTo(page + 1)}
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </nav>
      )}
    </div>
  );
}

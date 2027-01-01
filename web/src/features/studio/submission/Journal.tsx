import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { askToConfirm } from "@/components/ui/ask";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { LoadError, SearchBox, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { safeExternalHref } from "@/lib/urls";
import { selectClass } from "@/features/studio/pipeline/Field";
import { agentPrompts } from "../agentPrompts";
import { studioApi, type ProjectSummary } from "../studioApi";
import { JournalForm } from "./JournalForm";
import { JournalList } from "./JournalList";
import { formatsWords } from "./labels";
import { Templates } from "./Templates";
import type { ChecklistsResponse, JournalSpec, JournalsResponse } from "./types";

type FieldFilter = "project" | "mine" | "all";

export function Journal({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const sectionRef = useRef<HTMLElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const chooseAnotherRef = useRef<HTMLSpanElement | null>(null);
  const wantChooseFocus = useRef(false);

  const [browsing, setBrowsing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>("project");
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);

  const checklistsQ = useQuery({
    queryKey: ["studio", "checklists", slug],
    queryFn: () => studioApi.get<ChecklistsResponse>(`/projects/${slug}/checklists`),
  });
  const projectQ = useQuery({
    queryKey: ["studio", "project", slug],
    queryFn: () => studioApi.get<{ project: ProjectSummary }>(`/projects/${slug}`),
  });

  const project = projectQ.data?.project;
  const projectFields =
    [project?.domain_pack ?? "general", ...(project?.secondary_domain_packs ?? [])]
      .filter(Boolean)
      .join(",") || "all";
  const showFields = projectFields !== "all";

  const listDomain = fieldFilter === "project" ? projectFields : "all";
  const listOnlyEnabled = fieldFilter === "mine";
  const listQ = useQuery({
    queryKey: ["studio", "journals", listDomain, listOnlyEnabled],
    queryFn: () =>
      studioApi.get<JournalsResponse>(
        `/journals?domain_pack=${encodeURIComponent(listDomain)}${
          listOnlyEnabled ? "&only_enabled=true" : ""
        }`
      ),
    // Not before it is known which field the project has.
    enabled: !projectQ.isPending,
    placeholderData: keepPreviousData,
  });

  const targetJournalId = checklistsQ.data?.target_journal_id ?? null;
  const lookupQ = useQuery({
    queryKey: ["studio", "journals", "all", false],
    queryFn: () => studioApi.get<JournalsResponse>(`/journals?domain_pack=all`),
    enabled: Boolean(targetJournalId),
  });

  const journals = listQ.data?.journals ?? [];
  const candidates = [...(lookupQ.data?.journals ?? []), ...(listQ.data?.journals ?? [])];
  const chosenJournal = targetJournalId
    ? candidates.find((journal) => journal.id === targetJournalId)
    : undefined;
  const chosenName = chosenJournal
    ? chosenJournal.name
    : targetJournalId
      ? targetJournalId.replace(/_/g, " ")
      : "";

  const showList = !checklistsQ.isPending && (!targetJournalId || browsing);

  useEffect(() => {
    if (!showList && wantChooseFocus.current) {
      wantChooseFocus.current = false;
      chooseAnotherRef.current?.querySelector("button")?.focus();
    }
  }, [showList]);

  const focusSection = () => sectionRef.current?.focus();

  const chooseM = useMutation({
    mutationFn: (journal: JournalSpec) =>
      studioApi.post(`/projects/${slug}/journal`, {
        journal_id: journal.id,
        reporting_standard: journal.checklists?.[0] ?? null,
      }),
    onSuccess: async (_, journal) => {
      pushToast(`${journal.name} chosen`);
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      // The list stays until the page knows the new choice, so the old one does not flash up.
      wantChooseFocus.current = true;
      await qc.invalidateQueries({ queryKey: ["studio", "checklists", slug] });
      setBrowsing(false);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const deleteM = useMutation({
    mutationFn: (id: string) => studioApi.del(`/journals/${id}`),
    onSuccess: async (_, id) => {
      pushToast("Journal deleted");
      await qc.invalidateQueries({ queryKey: ["studio", "journals"] });
      if (targetJournalId === id) {
        await qc.invalidateQueries({ queryKey: ["studio", "checklists", slug] });
        await qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      }
      sectionRef.current?.focus();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const handleDelete = (journal: JournalSpec) => {
    void askToConfirm({
      title: "Delete this journal?",
      body: journal.name,
      confirmLabel: "Delete",
      danger: true,
    }).then((confirmed) => {
      if (confirmed) deleteM.mutate(journal.id);
    });
  };

  const closeForm = () => {
    setAdding(false);
    addButtonRef.current?.focus();
  };

  const query = search.trim().toLowerCase();
  const filtered = query
    ? journals.filter((journal) =>
        `${journal.name}\n${journal.short_name ?? ""}\n${journal.publisher}`.toLowerCase().includes(query)
      )
    : journals;
  const shown = showAll ? filtered : filtered.slice(0, 6);
  const moreCount = filtered.length - shown.length;
  const showSearch = journals.length > 6 || search !== "";

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="journal-title"
      className="focus:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <h2 id="journal-title" className="text-base font-semibold">
          Journal
        </h2>
        {showList && (
          <div className="flex flex-wrap items-center gap-2">
            <AgentPromptButton
              prompt={agentPrompts.matchJournal(slug)}
              label="Ask your agent to match one"
              size="xs"
              testId="ask-agent-match-journal"
            />
            <Button
              ref={addButtonRef}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setAdding(true)}
            >
              Add a journal
            </Button>
          </div>
        )}
      </div>

      {checklistsQ.isPending && <Skeleton className="h-14 w-full" />}

      {!showList && targetJournalId && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-2">
          <div className="min-w-0 flex-1 basis-60 space-y-1">
            <p className="break-words text-sm font-medium text-foreground">{chosenName}</p>
            {chosenJournal && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {chosenJournal.publisher && <Tag>{chosenJournal.publisher}</Tag>}
                {chosenJournal.formats.length > 0 && (
                  <Tag>{formatsWords(chosenJournal.formats)}</Tag>
                )}
                <Tag>Abstract up to {chosenJournal.abstract_max_words} words</Tag>
                {(() => {
                  const guidelinesHref = safeExternalHref(
                    chosenJournal.official_url || chosenJournal.author_guidelines_url
                  );
                  return guidelinesHref ? (
                    <a
                      href={guidelinesHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cn(factLinkClass, "text-sm text-foreground")}
                    >
                      Author guidelines
                    </a>
                  ) : null;
                })()}
              </div>
            )}
          </div>
          <span ref={chooseAnotherRef}>
            <TextButton
              onClick={() => {
                setBrowsing(true);
                focusSection();
              }}
            >
              Choose another
            </TextButton>
          </span>
        </div>
      )}

      {showList && (
        <div className="space-y-3">
          {adding && <JournalForm onClose={closeForm} onSaved={closeForm} />}

          {((browsing && targetJournalId) || showSearch || showFields) && (
            <div className="flex flex-wrap items-center gap-2">
              {browsing && targetJournalId && (
                <TextButton
                  onClick={() => {
                    wantChooseFocus.current = true;
                    setBrowsing(false);
                  }}
                >
                  Keep this one
                </TextButton>
              )}
              {showSearch && (
                <SearchBox
                  value={search}
                  onChange={(value) => {
                    setSearch(value);
                    setShowAll(false);
                  }}
                  label="Search journals"
                />
              )}
              {showFields && (
                <select
                  aria-label="Fields"
                  value={fieldFilter}
                  onChange={(e) => {
                    setFieldFilter(e.target.value as FieldFilter);
                    setShowAll(false);
                  }}
                  className={cn(selectClass, "h-9 w-auto max-w-full")}
                >
                  <option value="project">This project's field</option>
                  <option value="mine">My fields</option>
                  <option value="all">All fields</option>
                </select>
              )}
            </div>
          )}

          {!listQ.data && listQ.isPending ? (
            <div className="space-y-2" aria-busy="true">
              {Array.from({ length: 3 }).map((_, index) => (
                <Skeleton key={index} className="h-14 w-full" />
              ))}
            </div>
          ) : listQ.isError && !listQ.data ? (
            <LoadError
              what="the journals"
              error={listQ.error}
              onRetry={() => void listQ.refetch()}
            />
          ) : (
            <JournalList
              journals={shown}
              targetJournalId={targetJournalId}
              choosing={chooseM.isPending}
              showMoreCount={moreCount}
              onShowMore={() => setShowAll(true)}
              onChoose={(journal) => chooseM.mutate(journal)}
              onDelete={handleDelete}
            />
          )}
        </div>
      )}

      <Templates slug={slug} chosenJournalName={chosenName} onFocusFallback={focusSection} />
    </section>
  );
}

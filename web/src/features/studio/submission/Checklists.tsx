import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { selectClass } from "@/features/studio/pipeline/Field";
import { studioApi } from "../studioApi";
import { normalizeStandardId } from "./labels";
import type { ChecklistItem, ChecklistSpec, ChecklistsResponse, JournalsResponse } from "./types";

function updateItem(
  prev: ChecklistsResponse,
  checklistId: string,
  itemId: string,
  patch: Partial<ChecklistItem>
): ChecklistsResponse {
  const checklists = prev.checklists.map((checklist) => {
    if (checklist.id !== checklistId) return checklist;
    const items = checklist.items.map((item) =>
      item.id === itemId ? { ...item, ...patch } : item
    );
    return {
      ...checklist,
      items,
      completed_count: items.filter((item) => item.checked).length,
    };
  });
  return {
    ...prev,
    checklists,
    completed_count: checklists.reduce((sum, checklist) => sum + checklist.completed_count, 0),
  };
}

function ChecklistRow({
  slug,
  checklistId,
  item,
  onToggle,
}: {
  slug: string;
  checklistId: string;
  item: ChecklistItem;
  onToggle: (checked: boolean) => void;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const noteWrapRef = useRef<HTMLSpanElement | null>(null);
  // The note that is expected once the editor is closed: until then the button may still move.
  const awaitedNote = useRef<string | null>(null);
  const note = item.note ?? "";
  const queryKey = ["studio", "checklists", slug];

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (editing || awaitedNote.current === null) return;
    const active = document.activeElement;
    if (!active || active === document.body) {
      noteWrapRef.current?.querySelector("button")?.focus();
    }
    if (note === awaitedNote.current) awaitedNote.current = null;
  }, [editing, note]);

  const closeEditor = (expected: string) => {
    awaitedNote.current = expected;
    setEditing(false);
  };

  const saveNoteM = useMutation({
    mutationFn: (note: string) =>
      studioApi.patch(`/projects/${slug}/checklists/${checklistId}/${item.id}`, {
        checked: item.checked,
        note,
      }),
    onMutate: async (note) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<ChecklistsResponse>(queryKey);
      if (prev) qc.setQueryData(queryKey, updateItem(prev, checklistId, item.id, { note }));
      return { prev };
    },
    onSuccess: () => {
      closeEditor(awaitedNote.current ?? draft);
    },
    onError: (e: Error, _note, ctx) => {
      awaitedNote.current = null;
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev);
      pushToast(e.message, "destructive");
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey });
    },
  });

  const openEditor = () => {
    setDraft(item.note ?? "");
    setEditing(true);
  };

  const noteButton = (
    <span ref={noteWrapRef}>
      <TextButton
        aria-label={`${note ? "Change the note" : "Add a note"} for ${item.label}`}
        onClick={openEditor}
      >
        {note ? "Change the note" : "Add a note"}
      </TextButton>
    </span>
  );

  return (
    <li className="space-y-1 py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <label className="flex min-w-0 flex-1 basis-60 items-start gap-2.5">
          <input
            type="checkbox"
            checked={item.checked}
            onChange={(e) => onToggle(e.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <span
            className={cn(
              "break-words text-sm",
              item.checked ? "text-muted-foreground" : "text-foreground"
            )}
          >
            {item.label}
          </span>
        </label>
        {!note && !editing && noteButton}
      </div>

      {editing ? (
        <form
          className="flex flex-wrap items-center gap-2 pl-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (!saveNoteM.isPending) saveNoteM.mutate(draft);
          }}
        >
          <Input
            ref={inputRef}
            aria-label={`Note for ${item.label}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") closeEditor(note);
            }}
            className="h-8 max-w-sm"
          />
          <Button type="submit" size="sm" disabled={saveNoteM.isPending}>
            {saveNoteM.isPending ? "Saving..." : "Save"}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => closeEditor(note)}>
            Cancel
          </Button>
        </form>
      ) : (
        note && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-6">
            <p className="break-words text-sm text-muted-foreground">{note}</p>
            {noteButton}
          </div>
        )
      )}
    </li>
  );
}

export function Checklists({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const [pickedId, setPickedId] = useState("");
  const queryKey = ["studio", "checklists", slug];

  const checklistsQ = useQuery({
    queryKey,
    queryFn: () => studioApi.get<ChecklistsResponse>(`/projects/${slug}/checklists`),
  });

  const targetJournalId = checklistsQ.data?.target_journal_id ?? null;
  const journalsQ = useQuery({
    queryKey: ["studio", "journals", "all", false],
    queryFn: () => studioApi.get<JournalsResponse>(`/journals?domain_pack=all`),
    enabled: Boolean(targetJournalId),
  });

  const checklists = checklistsQ.data?.checklists ?? [];
  const reportingStandard = checklistsQ.data?.reporting_standard ?? null;
  const recommendedId = normalizeStandardId(reportingStandard);
  const fallbackId =
    checklists.find((checklist) => checklist.id === recommendedId)?.id ??
    checklists.find((checklist) => checklist.completed_count > 0)?.id ??
    checklists[0]?.id ??
    "";
  const activeId =
    pickedId && checklists.some((checklist) => checklist.id === pickedId) ? pickedId : fallbackId;
  const active = checklists.find((checklist) => checklist.id === activeId);

  const chosenJournal = targetJournalId
    ? (journalsQ.data?.journals ?? []).find((journal) => journal.id === targetJournalId)
    : undefined;

  const journalIds = new Set<string>();
  if (targetJournalId) {
    for (const id of chosenJournal?.checklists ?? []) journalIds.add(id);
    if (recommendedId) journalIds.add(recommendedId);
  }
  const inJournal = checklists.filter((checklist) => journalIds.has(checklist.id));
  const others = checklists.filter((checklist) => !journalIds.has(checklist.id));

  const toggleM = useMutation({
    mutationFn: ({
      checklistId,
      itemId,
      checked,
    }: {
      checklistId: string;
      itemId: string;
      checked: boolean;
    }) => studioApi.patch(`/projects/${slug}/checklists/${checklistId}/${itemId}`, { checked }),
    onMutate: async ({ checklistId, itemId, checked }) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<ChecklistsResponse>(queryKey);
      if (prev) qc.setQueryData(queryKey, updateItem(prev, checklistId, itemId, { checked }));
      return { prev };
    },
    onError: (e: Error, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev);
      pushToast(e.message, "destructive");
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey });
    },
  });

  const optionFor = (checklist: ChecklistSpec) => (
    <option key={checklist.id} value={checklist.id}>
      {checklist.title} ({checklist.completed_count} of {checklist.total_count})
    </option>
  );

  return (
    <section aria-labelledby="checklists-title" tabIndex={-1} className="focus:outline-none">
      <h2 id="checklists-title" className="text-base font-semibold">
        Checklists
      </h2>

      {checklistsQ.isPending ? (
        <div className="space-y-2 pt-3" aria-busy="true">
          <Skeleton className="h-9 w-64" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : checklistsQ.isError ? (
        <LoadError
          what="the checklists"
          error={checklistsQ.error}
          onRetry={() => void checklistsQ.refetch()}
        />
      ) : (
        <div className="space-y-4 pt-3">
          {checklists.length > 0 && active && (
            <div className="flex flex-wrap items-center gap-3">
              <select
                aria-label="Checklist"
                value={activeId}
                onChange={(e) => setPickedId(e.target.value)}
                className={cn(selectClass, "h-9 w-auto max-w-full")}
              >
                {targetJournalId ? (
                  <>
                    {inJournal.length > 0 && (
                      <optgroup label="For your journal">{inJournal.map(optionFor)}</optgroup>
                    )}
                    <optgroup label="Others">{others.map(optionFor)}</optgroup>
                  </>
                ) : (
                  checklists.map(optionFor)
                )}
              </select>
              <span className="text-sm text-muted-foreground">
                {active.completed_count} of {active.total_count} done
              </span>
            </div>
          )}

          {checklists.length === 0 && (
            <p className="text-sm text-muted-foreground">No checklists for this field.</p>
          )}
          {active && (
            <ul aria-label={active.title} className="divide-y divide-border border-y border-border">
              {active.items.map((item) => (
                <ChecklistRow
                  key={item.id}
                  slug={slug}
                  checklistId={active.id}
                  item={item}
                  onToggle={(checked) =>
                    toggleM.mutate({ checklistId: active.id, itemId: item.id, checked })
                  }
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

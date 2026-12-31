import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { SearchBox, LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { humanizeStage } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { studioApi } from "../studioApi";
import { selectClass } from "./Field";
import { TaskForm } from "./TaskForm";
import { TaskRow } from "./TaskRow";
import type { TaskRow as Task } from "./types";

/** Who does what: tasks for people, for agents, and for both. */
export function Plan({
  slug,
  phase,
  onChanged,
}: {
  slug: string;
  phase: string;
  onChanged: () => Promise<unknown>;
}) {
  const [adding, setAdding] = useState(false);
  const [whose, setWhose] = useState("all");
  const [search, setSearch] = useState("");
  const sectionRef = useRef<HTMLElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);

  const tasksQ = useQuery({
    queryKey: ["studio", "tasks", slug],
    queryFn: () => studioApi.get<{ tasks: Task[] }>(`/projects/${slug}/tasks`),
  });
  const allTasks = useMemo(() => tasksQ.data?.tasks ?? [], [tasksQ.data?.tasks]);
  const openCount = allTasks.filter((t) => t.status !== "done").length;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTasks.filter((t) => {
      if (whose !== "all" && t.owner !== whose) return false;
      if (!q) return true;
      return `${t.title}\n${t.description ?? ""}\n${humanizeStage(t.phase)}\n${t.category}`
        .toLowerCase()
        .includes(q);
    });
  }, [allTasks, whose, search]);
  const openTasks = filtered.filter((t) => t.status !== "done");
  const orderedOpen = [
    ...openTasks.filter((t) => t.owner !== "ai"),
    ...openTasks.filter((t) => t.owner === "ai"),
  ];
  const doneTasks = filtered.filter((t) => t.status === "done");
  const focusSection = () => sectionRef.current?.focus();

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="plan-title"
      className="focus:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <h2 id="plan-title" className="text-base font-semibold">
          Plan
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.manageTasks(slug)}
            label="Ask your agent to plan"
            size="xs"
            testId="ask-agent-manage-tasks"
          />
          <Button
            ref={addButtonRef}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setAdding(true)}
          >
            Add task
          </Button>
        </div>
      </div>

      {adding && (
        <TaskForm
          slug={slug}
          phase={phase}
          onAdded={() => void onChanged()}
          onClose={() => {
            setAdding(false);
            addButtonRef.current?.focus();
          }}
        />
      )}

      {tasksQ.isPending ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      ) : tasksQ.isError ? (
        <LoadError what="the plan" error={tasksQ.error} onRetry={() => void tasksQ.refetch()} />
      ) : allTasks.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tasks yet.</p>
      ) : (
        <>
          {(openCount > 6 || search !== "" || whose !== "all") && (
            <div className="flex flex-wrap items-center gap-2 pb-3">
              <SearchBox value={search} onChange={setSearch} label="Search tasks" />
              <select
                aria-label="Whose tasks"
                value={whose}
                onChange={(e) => setWhose(e.target.value)}
                className={cn(selectClass, "h-9 w-auto max-w-full")}
              >
                <option value="all">Everyone</option>
                <option value="human">You</option>
                <option value="ai">Your agent</option>
                <option value="joint">You and your agent</option>
              </select>
            </div>
          )}
          {filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground">No tasks match.</p>
          ) : (
            <>
              {orderedOpen.length > 0 ? (
                <ul
                  aria-label="Open tasks"
                  className="divide-y divide-border border-y border-border"
                >
                  {orderedOpen.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      currentPhase={phase}
                      onChanged={onChanged}
                      onFocusSection={focusSection}
                    />
                  ))}
                </ul>
              ) : openCount === 0 ? (
                <p className="text-sm text-muted-foreground">Everything is done.</p>
              ) : null}
              {doneTasks.length > 0 && (
                <Fold title="Done" hint={String(doneTasks.length)} className="pt-3">
                  <ul
                    aria-label="Finished tasks"
                    className="divide-y divide-border border-y border-border"
                  >
                    {doneTasks.map((task) => (
                      <TaskRow
                        key={task.id}
                        task={task}
                        currentPhase={phase}
                        onChanged={onChanged}
                        onFocusSection={focusSection}
                      />
                    ))}
                  </ul>
                </Fold>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { humanizeStage, STAGE_LABELS, TASK_STATUS_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { studioApi } from "../studioApi";
import { Field, selectClass } from "./Field";
import type { TaskRow } from "./types";

const OWNERS: Record<string, string> = { human: "Human", ai: "AI", joint: "Joint" };
const CATEGORIES = ["general", "data", "software", "hardware", "ethics", "writing", "review"];
const filterClass = cn(selectClass, "h-8 w-auto max-w-full");

const isYourTurn = (task: TaskRow) => task.owner !== "ai" && task.status !== "done";

function AddTask({
  slug,
  phase: currentPhase,
  onAdded,
  onClose,
}: {
  slug: string;
  phase: string;
  onAdded: () => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [owner, setOwner] = useState("human");
  const [phase, setPhase] = useState(currentPhase);
  const [category, setCategory] = useState("general");
  const addM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/tasks`, { title, description: "", owner, phase, category }),
    onSuccess: () => {
      pushToast("Added task");
      setTitle("");
      onAdded();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <form
      aria-label="Add a task"
      className="grid gap-3 border-t border-border py-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))_auto] lg:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) addM.mutate();
      }}
    >
      <Field label="Task">
        <Input
          autoFocus
          placeholder="e.g., Collect 20 EEG sessions"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label="Who does it">
        <select value={owner} onChange={(e) => setOwner(e.target.value)} className={selectClass}>
          {Object.entries(OWNERS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Phase">
        <select value={phase} onChange={(e) => setPhase(e.target.value)} className={selectClass}>
          {Object.entries(STAGE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Category">
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className={cn(selectClass, "capitalize")}
        >
          {CATEGORIES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={!title.trim() || addM.isPending}>
          Add
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </form>
  );
}

function Task({ task, onChanged }: { task: TaskRow; onChanged: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const checklist = task.checklist ?? [];
  const hasDetails = Boolean(task.description) || checklist.length > 0;
  const done = task.status === "done";

  const statusM = useMutation({
    mutationFn: (status: string) => studioApi.patch(`/tasks/${task.id}`, { status }),
    onSuccess: onChanged,
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  const deleteM = useMutation({
    mutationFn: () => studioApi.del(`/tasks/${task.id}`),
    onSuccess: () => {
      pushToast("Removed task");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const title = (
    <span
      className={cn(
        "break-words text-sm font-medium",
        done ? "text-muted-foreground line-through" : "text-foreground"
      )}
    >
      {task.title}
    </span>
  );

  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          {hasDetails ? (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="flex items-start gap-1 rounded text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {expanded ? (
                <ChevronDown className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              {title}
            </button>
          ) : (
            title
          )}
          <div className="flex flex-wrap items-center gap-x-2">
            <Tag>{OWNERS[task.owner] ?? task.owner}</Tag>
            <Tag>{humanizeStage(task.phase)}</Tag>
            {task.category && task.category !== "general" && (
              <Tag className="capitalize">{task.category}</Tag>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <select
            aria-label={`Status for ${task.title}`}
            value={task.status}
            disabled={statusM.isPending}
            onChange={(e) => statusM.mutate(e.target.value)}
            className={cn(
              filterClass,
              task.status === "blocked" && "border-danger-fill/60 font-medium text-danger"
            )}
          >
            {Object.entries(TASK_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label={`Delete task ${task.title}`}
            title="Delete task"
            disabled={deleteM.isPending}
            onClick={() => deleteM.mutate()}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-danger-fill/10 hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      {expanded && hasDetails && (
        <div className="space-y-1 pb-1 pl-5 pt-2 text-sm text-muted-foreground">
          {task.description && <p className="whitespace-pre-line">{task.description}</p>}
          {checklist.length > 0 && (
            <ul>
              {checklist.map((item, idx) => (
                <li key={idx} className="flex items-start gap-1.5">
                  <span aria-hidden="true">{item.done ? "☑" : "☐"}</span>
                  <span className={item.done ? "line-through" : ""}>{item.text || item.label}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

/** Who does what: tasks for people, for agents, and for both. */
export function Plan({
  slug,
  phase,
  onChanged,
}: {
  slug: string;
  phase: string;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [owner, setOwner] = useState("all");
  const [status, setStatus] = useState("all");
  const [phaseFilter, setPhaseFilter] = useState("all");
  const [search, setSearch] = useState("");

  const tasksQ = useQuery({
    queryKey: ["studio", "tasks", slug],
    queryFn: () => studioApi.get<{ tasks: TaskRow[] }>(`/projects/${slug}/tasks`),
  });
  const tasks = useMemo(() => tasksQ.data?.tasks ?? [], [tasksQ.data?.tasks]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (owner === "my_turn" ? !isYourTurn(t) : owner !== "all" && t.owner !== owner) return false;
      if (status === "not_done" ? t.status === "done" : status !== "all" && t.status !== status)
        return false;
      if (phaseFilter !== "all" && t.phase !== phaseFilter) return false;
      return !q || `${t.title}\n${t.description ?? ""}`.toLowerCase().includes(q);
    });
  }, [tasks, owner, status, phaseFilter, search]);
  const ownedBy = (key: string) => tasks.filter((t) => t.owner === key).length;

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold">Plan</h2>
          <InfoTooltip
            title="Who does what"
            content="People own the work that needs hands or responsibility: collecting data, lab work, ethics approval, signing gates. Agents do the computing: cleaning data, modelling, drafting and automatic checks."
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.manageTasks(slug)}
            label="Ask Agent to Plan Tasks"
            size="xs"
            testId="ask-agent-manage-tasks"
          />
          {!adding && (
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add task
            </Button>
          )}
        </div>
      </div>

      {adding && (
        <AddTask slug={slug} phase={phase} onAdded={onChanged} onClose={() => setAdding(false)} />
      )}

      {tasks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pb-3">
          <select
            aria-label="Filter tasks by owner"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            className={filterClass}
          >
            <option value="all">Everyone ({tasks.length})</option>
            <option value="my_turn">My turn ({tasks.filter(isYourTurn).length})</option>
            {Object.entries(OWNERS).map(([value, label]) => (
              <option key={value} value={value}>
                {label} ({ownedBy(value)})
              </option>
            ))}
          </select>
          <select
            aria-label="Filter tasks by status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className={filterClass}
          >
            <option value="all">All statuses</option>
            <option value="not_done">Not done</option>
            {Object.entries(TASK_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter tasks by phase"
            value={phaseFilter}
            onChange={(e) => setPhaseFilter(e.target.value)}
            className={filterClass}
          >
            <option value="all">All phases</option>
            {Object.entries(STAGE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <Input
            aria-label="Search tasks"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tasks..."
            className="h-8 w-56 max-w-full text-xs"
          />
        </div>
      )}

      {visible.length === 0 ? (
        <p className="border-y border-border py-6 text-center text-sm text-muted-foreground">
          {tasksQ.isPending
            ? "Loading tasks..."
            : tasksQ.isError
              ? "Unable to load tasks."
              : tasks.length === 0
                ? "No tasks yet."
                : "No tasks match these filters."}
        </p>
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {visible.map((task) => (
            <Task key={task.id} task={task} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </section>
  );
}

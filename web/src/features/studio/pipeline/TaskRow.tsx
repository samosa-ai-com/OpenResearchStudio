import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Ban, Circle, Clock, Trash2 } from "lucide-react";
import { ActionsMenu, type MenuAction } from "@/components/ui/ActionsMenu";
import { askToConfirm } from "@/components/ui/ask";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { humanizeStage, TASK_STATUS_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { studioApi } from "../studioApi";
import { OWNER_LABELS } from "./tasks";
import type { TaskRow as Task } from "./types";

/** One task: a checkbox, what it is, who does it, and a small menu for the rest. */
export function TaskRow({
  task,
  currentPhase,
  onChanged,
  onFocusSection,
}: {
  task: Task;
  currentPhase: string;
  onChanged: () => Promise<unknown>;
  onFocusSection: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const rowRef = useRef<HTMLLIElement | null>(null);
  const checklist = task.checklist ?? [];
  const hasDetails = Boolean(task.description) || checklist.length > 0;
  const done = task.status === "done";

  // The row goes away: take the focus along, unless the person is already elsewhere.
  const leaveRow = () => {
    const active = document.activeElement;
    if (!active || active === document.body || rowRef.current?.contains(active)) onFocusSection();
  };

  const statusM = useMutation({
    mutationFn: (status: string) => studioApi.patch(`/tasks/${task.id}`, { status }),
    // Wait for the new list, so that the checkbox does not jump back meanwhile.
    onSuccess: async (_data, status) => {
      await onChanged();
      if ((status === "done") !== done) leaveRow();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  const deleteM = useMutation({
    mutationFn: () => studioApi.del(`/tasks/${task.id}`),
    onSuccess: async () => {
      pushToast("Task deleted");
      await onChanged();
      leaveRow();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const titleClass = cn(
    "break-words text-sm font-medium",
    done ? "text-muted-foreground" : "text-foreground"
  );

  const statusActions: MenuAction[] =
    task.status === "done"
      ? [
          {
            label: "Mark as not started",
            Icon: Circle,
            onSelect: () => statusM.mutate("pending"),
          },
        ]
      : [
          ...(task.status !== "pending"
            ? [
                {
                  label: "Mark as not started",
                  Icon: Circle,
                  onSelect: () => statusM.mutate("pending"),
                },
              ]
            : []),
          ...(task.status !== "in_progress"
            ? [
                {
                  label: "Mark as in progress",
                  Icon: Clock,
                  onSelect: () => statusM.mutate("in_progress"),
                },
              ]
            : []),
          ...(task.status !== "blocked"
            ? [
                {
                  label: "Mark as blocked",
                  Icon: Ban,
                  onSelect: () => statusM.mutate("blocked"),
                },
              ]
            : []),
        ];

  const actions: MenuAction[] = [
    ...statusActions,
    {
      label: "Delete",
      Icon: Trash2,
      danger: true,
      onSelect: () => {
        void askToConfirm({
          title: "Delete this task?",
          body: task.title,
          confirmLabel: "Delete",
          danger: true,
        }).then((confirmed) => {
          if (confirmed) deleteM.mutate();
        });
      },
    },
  ];

  return (
    <li ref={rowRef} className="py-2.5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-60 items-start gap-2.5">
          <input
            type="checkbox"
            aria-label={`Done: ${task.title}`}
            checked={statusM.isPending ? statusM.variables === "done" : done}
            onChange={(e) => {
              if (!statusM.isPending) statusM.mutate(e.target.checked ? "done" : "pending");
            }}
            className="mt-0.5 accent-primary"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {hasDetails ? (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((v) => !v)}
                  className="rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className={titleClass}>{task.title}</span>
                </button>
              ) : (
                <span className={titleClass}>{task.title}</span>
              )}
              {task.status === "blocked" && (
                <Status tone="danger">{TASK_STATUS_LABELS.blocked}</Status>
              )}
              {task.status === "in_progress" && (
                <Status tone="info">{TASK_STATUS_LABELS.in_progress}</Status>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Tag>{OWNER_LABELS[task.owner] ?? task.owner}</Tag>
              {task.phase !== currentPhase && <Tag>{humanizeStage(task.phase)}</Tag>}
              {task.category && task.category !== "general" && (
                <Tag className="capitalize">{task.category}</Tag>
              )}
            </div>
          </div>
        </div>
        <ActionsMenu label={`Actions for ${task.title}`} actions={actions} />
      </div>
      {expanded && hasDetails && (
        <div className="space-y-1 pb-1 pl-7 pt-2 text-sm text-muted-foreground">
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

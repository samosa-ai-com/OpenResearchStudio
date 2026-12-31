import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { STAGE_LABELS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { studioApi } from "../studioApi";
import { Field, selectClass } from "./Field";
import { CATEGORIES, OWNER_LABELS } from "./tasks";

/** A small form to add a task. Stays open so several can be added in a row. */
export function TaskForm({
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
  const titleRef = useRef<HTMLInputElement | null>(null);
  const addM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/tasks`, { title, description: "", owner, phase, category }),
    onSuccess: () => {
      pushToast("Task added");
      setTitle("");
      titleRef.current?.focus();
      onAdded();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <form
      aria-label="Add a task"
      className="space-y-3 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) addM.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="What needs doing">
          <Input
            ref={titleRef}
            autoFocus
            placeholder="e.g., Collect 20 EEG sessions"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field label="Who does it">
          <select value={owner} onChange={(e) => setOwner(e.target.value)} className={selectClass}>
            {Object.entries(OWNER_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Fold title="More" hint="phase, category">
        <div className="grid gap-3 sm:grid-cols-2">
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
        </div>
      </Fold>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!title.trim() || addM.isPending}>
          Add
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </form>
  );
}

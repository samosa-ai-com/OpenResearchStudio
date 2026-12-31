import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { Field, selectClass } from "../pipeline/Field";
import { studioApi } from "../studioApi";
import { MEMORY_CATEGORIES } from "./memory";

export const textareaClass =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function MemoryForm({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [lesson, setLesson] = useState("");
  const [projectId, setProjectId] = useState("");
  const [category, setCategory] = useState("lessons_learned");
  const [appliesWhen, setAppliesWhen] = useState("");
  const [tags, setTags] = useState("");

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () =>
      studioApi.get<{ projects: Array<{ id: string; name: string }> }>("/projects"),
  });

  const saveM = useMutation({
    mutationFn: () =>
      studioApi.post("/memory", {
        category,
        scope: projectId ? "project" : "lab",
        project_id: projectId || null,
        title: title.trim(),
        lesson: lesson.trim(),
        applies_when: appliesWhen.trim(),
        tags: tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      pushToast("Saved to memory");
      void qc.invalidateQueries({ queryKey: ["studio", "memory"] });
      onClose();
    },
  });

  const ready = title.trim() !== "" && lesson.trim() !== "";

  return (
    <form
      aria-labelledby="add-memory-title"
      className="space-y-4 rounded-lg border border-border bg-card p-4 md:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) saveM.mutate();
      }}
    >
      <h2 id="add-memory-title" className="text-base font-semibold">
        Add to memory
      </h2>
      <Field label="Title">
        <Input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g., Portal exports use local time"
        />
      </Field>
      <Field label="What should agents remember?">
        <textarea
          value={lesson}
          onChange={(e) => setLesson(e.target.value)}
          placeholder="No patient data or passwords"
          rows={3}
          className={textareaClass}
        />
      </Field>
      <Field label="Used in" className="md:max-w-sm">
        <select
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          className={selectClass}
        >
          <option value="">All projects</option>
          {(projectsQ.data?.projects ?? []).map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </Field>
      <details className="text-sm">
        <summary className="w-fit cursor-pointer rounded-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          More choices{" "}
          <span className="font-normal text-muted-foreground">(when it applies, kind, tags)</span>
        </summary>
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <Field label="Applies when">
            <Input
              value={appliesWhen}
              onChange={(e) => setAppliesWhen(e.target.value)}
              placeholder="e.g., EEG channels are missing"
            />
          </Field>
          <Field label="Kind">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className={selectClass}
            >
              {MEMORY_CATEGORIES.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Tags, separated by commas">
            <Input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="e.g., eeg, qc"
            />
          </Field>
        </div>
      </details>
      {saveM.isError && (
        <p role="alert" className="text-sm text-danger">
          {saveM.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={!ready || saveM.isPending}>
          {saveM.isPending ? "Saving..." : "Save"}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

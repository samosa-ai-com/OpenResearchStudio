import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { Field, selectClass } from "@/features/studio/pipeline/Field";
import { api } from "@/lib/api";
import { PROBLEM_KINDS, PROBLEM_SEVERITIES } from "./problemKinds";

export function ProblemForm({
  onSaved,
  onCancel,
}: {
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [category, setCategory] = useState("behavioral_issue");
  const [severity, setSeverity] = useState("warning");

  const saveMutation = useMutation({
    mutationFn: () =>
      api.post("/api/v1/studio/diagnostics/issues", {
        title: title.trim(),
        description: details.trim(),
        category,
        severity,
      }),
    onSuccess: () => {
      pushToast("Written down");
      void queryClient.invalidateQueries({
        queryKey: ["studio", "diagnostics"],
      });
      onSaved();
    },
    onError: (err: Error) => {
      pushToast(err.message || "Could not save it", "destructive");
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !details.trim() || saveMutation.isPending) return;
    saveMutation.mutate();
  };

  return (
    <form onSubmit={submit} className="max-w-2xl space-y-3">
      <Field label="What happened">
        <Input
          autoFocus
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </Field>
      <Field label="Details">
        <textarea
          rows={3}
          value={details}
          onChange={(event) => setDetails(event.target.value)}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Kind">
          <select
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            className={selectClass}
          >
            {PROBLEM_KINDS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="How bad">
          <select
            value={severity}
            onChange={(event) => setSeverity(event.target.value)}
            className={selectClass}
          >
            {PROBLEM_SEVERITIES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={
            !title.trim() || !details.trim() || saveMutation.isPending
          }
        >
          {saveMutation.isPending ? "Saving..." : "Save"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saveMutation.isPending}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

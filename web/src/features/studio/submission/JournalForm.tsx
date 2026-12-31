import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { Field } from "@/features/studio/pipeline/Field";
import { studioApi } from "../studioApi";

export function JournalForm({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [publisher, setPublisher] = useState("");
  const [abstractMax, setAbstractMax] = useState("250");
  const [guidelinesUrl, setGuidelinesUrl] = useState("");

  const addM = useMutation({
    mutationFn: () =>
      studioApi.post("/journals", {
        name: name.trim(),
        publisher: publisher.trim(),
        abstract_max_words: Number(abstractMax) || 250,
        author_guidelines_url: guidelinesUrl.trim(),
      }),
    onSuccess: () => {
      pushToast("Journal saved");
      void qc.invalidateQueries({ queryKey: ["studio", "journals"] });
      onSaved();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return (
    <form
      aria-label="Add a journal"
      className="space-y-3 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !addM.isPending) addM.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Publisher">
          <Input value={publisher} onChange={(e) => setPublisher(e.target.value)} />
        </Field>
        <Field label="Longest abstract, in words">
          <Input
            type="number"
            value={abstractMax}
            onChange={(e) => setAbstractMax(e.target.value)}
          />
        </Field>
        <Field label="Author guidelines">
          <Input
            placeholder="https://..."
            value={guidelinesUrl}
            onChange={(e) => setGuidelinesUrl(e.target.value)}
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!name.trim() || addM.isPending}>
          Save
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

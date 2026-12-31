import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { describePivotImpact } from "@/lib/labels";
import { agentPrompts } from "../agentPrompts";
import { studioApi } from "../studioApi";
import { Field, selectClass } from "./Field";
import type { RevisionRow } from "./types";

function ChangeForm({
  slug,
  onAdded,
  onClose,
}: {
  slug: string;
  onAdded: () => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [rationale, setRationale] = useState("");
  const [impact, setImpact] = useState("Class B");
  const logM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/pivots`, { title, rationale, impact_class: impact }),
    onSuccess: () => {
      pushToast("Written down. You can decide it in the Inbox.");
      onAdded();
      onClose();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <form
      aria-label="Write down a change"
      className="space-y-3 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) logM.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="What changes">
          <Input
            autoFocus
            placeholder="e.g., Switch to an external validation cohort"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field label="What it affects">
          <select value={impact} onChange={(e) => setImpact(e.target.value)} className={selectClass}>
            <option value="Class A">
              The question, the main result or who takes part (opens gates 1 and 2 again)
            </option>
            <option value="Class B">The methods (opens gate 2 again)</option>
            <option value="Class C">Only wording (opens no gate)</option>
          </select>
        </Field>
        <Field label="Why" className="sm:col-span-2">
          <Input value={rationale} onChange={(e) => setRationale(e.target.value)} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!title.trim() || logM.isPending}>
          Save
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Changes to the study after it started, and those still waiting for a decision. */
export function StudyChanges({
  slug,
  revisions,
  onChanged,
}: {
  slug: string;
  revisions: RevisionRow[];
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const closeForm = () => {
    setAdding(false);
    openerRef.current?.focus();
  };

  return (
    <section aria-labelledby="changes-title">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <h2 id="changes-title" className="text-base font-semibold">
          Changes to the study
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.proposePivot(slug)}
            label="Ask your agent to draft one"
            size="xs"
            testId="ask-agent-propose-pivot"
          />
          <Button
            ref={openerRef}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setAdding(true)}
          >
            Write one down
          </Button>
        </div>
      </div>

      {adding && <ChangeForm slug={slug} onAdded={onChanged} onClose={closeForm} />}

      {revisions.length === 0 ? (
        <p className="text-sm text-muted-foreground">No changes so far.</p>
      ) : (
        <ul aria-label="Changes to the study" className="divide-y divide-border border-y border-border">
          {revisions.map((revision) => {
            const proposed = revision.status === "proposed";
            const impact = describePivotImpact(revision.impact_class);
            return (
              <li key={revision.id} className="space-y-1 py-3">
                <h3 className="break-words text-sm font-medium text-foreground">{revision.title}</h3>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {proposed ? (
                    <Status tone="warning">Not decided</Status>
                  ) : (
                    <Tag>
                      {revision.status === "approved"
                        ? "Approved"
                        : revision.status === "rejected"
                          ? "Rejected"
                          : revision.status}
                    </Tag>
                  )}
                  <Tag>{impact.text}</Tag>
                </div>
                {revision.rationale && (
                  <p className="text-sm text-muted-foreground">{revision.rationale}</p>
                )}
                {proposed && (
                  <Link
                    to={`/inbox?id=${encodeURIComponent(`pivot:${revision.id}`)}`}
                    className={`${factLinkClass} text-sm font-medium text-foreground`}
                  >
                    Decide in the Inbox
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { agentPrompts } from "../agentPrompts";
import { PivotDetail } from "../inbox/PivotDetail";
import { studioApi } from "../studioApi";
import { Field, selectClass } from "./Field";
import type { RevisionRow } from "./types";

function LogPivot({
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
      pushToast("Logged study pivot");
      onAdded();
      onClose();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  return (
    <form
      aria-label="Log a study pivot"
      className="grid gap-3 border-t border-border py-4 md:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) logM.mutate();
      }}
    >
      <Field label="What changes">
        <Input
          autoFocus
          placeholder="e.g., Switch to an external validation cohort"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label="How much it changes">
        <select value={impact} onChange={(e) => setImpact(e.target.value)} className={selectClass}>
          <option value="Class A">Class A: hypothesis, endpoint or cohort (reopens gates 1 and 2)</option>
          <option value="Class B">Class B: methods (reopens gate 2)</option>
          <option value="Class C">Class C: wording or metadata (reopens no gate)</option>
        </select>
      </Field>
      <Field label="Why" className="md:col-span-2">
        <Input value={rationale} onChange={(e) => setRationale(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={!title.trim() || logM.isPending}>
          {logM.isPending ? "Logging..." : "Log Pivot"}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Changes to the study after it started, and those still waiting for a decision. */
export function Pivots({
  slug,
  revisions,
  onChanged,
}: {
  slug: string;
  revisions: RevisionRow[];
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <section id="study-pivots" className="scroll-mt-28">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold">Study pivots</h2>
          <InfoTooltip
            title="Changing the study midway"
            content="A pivot records a change to the protocol after the study started. Approving one reopens gates: gates 1 and 2 for a new hypothesis, endpoint or cohort (class A), gate 2 for new methods (class B), none for wording (class C). Nothing is locked until you approve."
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.proposePivot(slug)}
            label="Draft Pivot via Agent"
            size="xs"
            testId="ask-agent-propose-pivot"
          />
          {!adding && (
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Log pivot
            </Button>
          )}
        </div>
      </div>

      {adding && <LogPivot slug={slug} onAdded={onChanged} onClose={() => setAdding(false)} />}

      {revisions.length === 0 ? (
        <p className="border-y border-border py-6 text-center text-sm text-muted-foreground">
          The study still follows its original protocol.
        </p>
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {revisions.map((revision) => {
            const proposed = revision.status === "proposed";
            return (
              <li key={revision.id} className="space-y-1 py-3">
                <h3 className="break-words text-sm font-medium text-foreground">{revision.title}</h3>
                <div className="flex flex-wrap items-center gap-x-2">
                  <Status
                    tone={proposed ? "warning" : revision.status === "approved" ? "success" : "neutral"}
                    className="capitalize"
                  >
                    {revision.status}
                  </Status>
                  <Tag>{revision.impact_class}</Tag>
                </div>
                {proposed ? (
                  <div className="max-w-3xl pt-2">
                    <PivotDetail
                      pivot={{ ...revision, project_slug: slug, options: revision.options ?? [] }}
                      onDone={onChanged}
                    />
                  </div>
                ) : (
                  revision.rationale && (
                    <p className="text-sm text-muted-foreground">{revision.rationale}</p>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

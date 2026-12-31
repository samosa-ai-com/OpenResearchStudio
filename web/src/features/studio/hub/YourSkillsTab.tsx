import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { askToConfirm } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pushToast } from "@/components/ui/toast";
import { humanizeStage } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { FALLBACK_DOMAIN_PACKS } from "../domainPackDefaults";
import { Field, selectClass } from "../pipeline/Field";
import { studioApi, type DomainPackInfo } from "../studioApi";
import { textareaClass } from "./MemoryForm";
import { Empty, LoadError } from "@/components/ui/listParts";
import { SkillList, SkillListSkeleton } from "./SkillList";
import type { SkillRow, SkillsResponse } from "./types";
import { isYours, yourSkillsQuery } from "./yourSkills";

const PHASES = [
  "any",
  "ideation",
  "literature",
  "design",
  "data",
  "analysis",
  "writing",
  "review",
  "submission",
];

function useSkillsChanged() {
  const qc = useQueryClient();
  return () => {
    for (const key of ["skills", "custom-skills"]) {
      void qc.invalidateQueries({ queryKey: ["studio", key] });
    }
  };
}

function NewSkill({ onClose }: { onClose: () => void }) {
  const changed = useSkillsChanged();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [domain, setDomain] = useState("lab");
  const [phase, setPhase] = useState("any");
  const packsQ = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () => studioApi.get<{ domain_packs: DomainPackInfo[] }>("/domain-packs"),
  });
  const packs = packsQ.data?.domain_packs?.length ? packsQ.data.domain_packs : FALLBACK_DOMAIN_PACKS;

  const saveM = useMutation({
    mutationFn: () =>
      studioApi.post<{ skill_id: string }>("/skills/custom", {
        name: name.trim(),
        description: description.trim(),
        domain,
        phase,
        body: body.trim(),
      }),
    onSuccess: (res) => {
      pushToast(`Created ${res.skill_id}`);
      changed();
      onClose();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  const ready = Boolean(name.trim() && description.trim() && body.trim());

  return (
    <form
      aria-labelledby="new-skill-title"
      className="space-y-4 rounded-lg border border-border bg-card p-4 md:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) saveM.mutate();
      }}
    >
      <h2 id="new-skill-title" className="text-base font-semibold">
        New skill
      </h2>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., my-lab-eeg-protocol"
          />
        </Field>
        <Field label="When should agents use it?">
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g., When cleaning EEG recordings"
          />
        </Field>
      </div>
      <Field label="Instructions, in Markdown">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={"# Protocol\n\n- Step 1: ...\n- Never: ..."}
          rows={8}
          className={cn(textareaClass, "font-mono")}
        />
      </Field>
      <details className="text-sm">
        <summary className="w-fit cursor-pointer rounded-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          More choices <span className="font-normal text-muted-foreground">(field, stage)</span>
        </summary>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Field label="Field">
            <select
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className={selectClass}
            >
              <option value="lab">Your lab</option>
              <option value="general">General</option>
              {packs.map((pack) => (
                <option key={pack.id} value={pack.id}>
                  {pack.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Stage">
            <select value={phase} onChange={(e) => setPhase(e.target.value)} className={selectClass}>
              {PHASES.map((value) => (
                <option key={value} value={value}>
                  {value === "any" ? "Any stage" : humanizeStage(value)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </details>
      <div className="flex gap-2">
        <Button type="submit" disabled={!ready || saveM.isPending}>
          {saveM.isPending ? "Creating..." : "Create skill"}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Skills written in this lab. Agents prefer them to the ones that came with the studio. */
export function YourSkillsTab() {
  const changed = useSkillsChanged();
  const [creating, setCreating] = useState(false);
  const skillsQ = useQuery<SkillsResponse>(yourSkillsQuery);
  const skills = (skillsQ.data?.skills ?? []).filter(isYours);

  const deleteM = useMutation({
    mutationFn: (id: string) => studioApi.del(`/skills/custom/${encodeURIComponent(id)}`),
    onSuccess: () => {
      pushToast("Deleted the skill");
      changed();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  const askToDelete = async (skill: SkillRow) => {
    const sure = await askToConfirm({
      title: `Delete custom skill "${skill.name}"?`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (sure) deleteM.mutate(skill.id);
  };

  return (
    <div role="tabpanel" aria-label="Your skills" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[60ch] text-sm text-muted-foreground">
          Your lab&apos;s own instructions. Agents prefer them to the built-in skills.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton prompt={agentPrompts.createCustomSkill()} label="Ask Agent to Author" />
          <Button type="button" aria-expanded={creating} onClick={() => setCreating((was) => !was)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New skill
          </Button>
        </div>
      </div>

      {creating && <NewSkill onClose={() => setCreating(false)} />}

      {skillsQ.isPending ? (
        <SkillListSkeleton />
      ) : skillsQ.isError ? (
        <LoadError what="your skills" error={skillsQ.error} onRetry={() => void skillsQ.refetch()} />
      ) : skills.length === 0 ? (
        !creating && <Empty title="No skills of your own yet" />
      ) : (
        <SkillList
          skills={skills}
          actionsFor={(skill) => [
            {
              label: "Delete…",
              Icon: Trash2,
              danger: true,
              disabled: deleteM.isPending,
              onSelect: () => void askToDelete(skill),
            },
          ]}
        />
      )}
    </div>
  );
}

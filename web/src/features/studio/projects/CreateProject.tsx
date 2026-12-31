import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, selectClass } from "../pipeline/Field";
import { studioApi, type DomainPackInfo, type ProjectSummary } from "../studioApi";
import { useProjectChange } from "./useProjectChange";

export function CreateProject({
  packs,
  enabledIds,
  onClose,
}: {
  packs: DomainPackInfo[];
  enabledIds: string[];
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [deliverable, setDeliverable] = useState("paper");
  const [subject, setSubject] = useState("auto");
  const [alsoFrom, setAlsoFrom] = useState<string[]>([]);
  const [autonomy, setAutonomy] = useState("supervised");

  const chosen = packs.filter((pack) => enabledIds.includes(pack.id));
  const yours = chosen.length > 0 ? chosen : packs;
  const others = packs.filter((pack) => !yours.includes(pack));

  const createM = useProjectChange(
    () => {
      const secondary = alsoFrom.filter((id) => id !== subject);
      return studioApi.post<{ project: ProjectSummary }>("/projects", {
        name: name.trim(),
        description,
        deliverable_type: deliverable,
        domain_pack: subject,
        autonomy_mode: autonomy,
        ...(secondary.length > 0 ? { secondary_domain_packs: secondary } : {}),
      });
    },
    { message: (r) => `Created project ${r.project.name}`, onDone: onClose }
  );

  return (
    <form
      aria-labelledby="create-project-title"
      className="space-y-4 rounded-lg border border-border bg-card p-4 md:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) createM.mutate(undefined);
      }}
    >
      <h2 id="create-project-title" className="text-base font-semibold">
        New project
      </h2>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Optimal Permutation Bounds"
            data-testid="project-name-input"
          />
        </Field>
        <Field label="Brief">
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What you want to find out, with what data"
            data-testid="project-desc-input"
          />
        </Field>
      </div>

      <details className="text-sm">
        <summary className="w-fit cursor-pointer rounded-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          More choices{" "}
          <span className="font-normal text-muted-foreground">
            (subject, what you hand in, who signs)
          </span>
        </summary>
        <div className="mt-4 space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Subject">
              <select
                data-testid="domain-pack-select"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className={selectClass}
              >
                <option value="auto">Work it out from the name and brief</option>
                <optgroup label="Your fields">
                  {yours.map((pack) => (
                    <option key={pack.id} value={pack.id}>
                      {pack.label}
                    </option>
                  ))}
                  <option value="general">General / Interdisciplinary Research</option>
                </optgroup>
                {others.length > 0 && (
                  <optgroup label="Other installed fields">
                    {others.map((pack) => (
                      <option key={pack.id} value={pack.id}>
                        {pack.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </Field>
            <Field label="What you will hand in">
              <select
                value={deliverable}
                onChange={(e) => setDeliverable(e.target.value)}
                className={selectClass}
              >
                <option value="paper">Research Paper</option>
                <option value="thesis">Thesis (not fully supported yet)</option>
                <option value="grant">Grant Proposal (not fully supported yet)</option>
                <option value="irb_protocol">IRB Protocol (not fully supported yet)</option>
              </select>
            </Field>
          </div>

          <fieldset>
            <legend className="pb-1.5 text-xs font-medium text-foreground">
              Also draw on{" "}
              <span className="font-normal text-muted-foreground">(optional, for work across fields)</span>
            </legend>
            <div className="flex flex-wrap gap-x-5 gap-y-1.5">
              {yours
                .filter((pack) => pack.id !== subject)
                .map((pack) => (
                  <label key={pack.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      data-testid={`create-secondary-pack-${pack.id}`}
                      checked={alsoFrom.includes(pack.id)}
                      onChange={(e) =>
                        setAlsoFrom((prev) =>
                          e.target.checked ? [...prev, pack.id] : prev.filter((id) => id !== pack.id)
                        )
                      }
                      className="accent-primary"
                    />
                    {pack.short_label || pack.label}
                  </label>
                ))}
            </div>
          </fieldset>

          <div className="space-y-1">
            <Field label="Who signs the gates" className="md:max-w-[calc(50%-0.5rem)]">
              <select
                value={autonomy}
                onChange={(e) => setAutonomy(e.target.value)}
                className={selectClass}
              >
                <option value="supervised">I sign every gate</option>
                <option value="autopilot_to_submission">Agents may pass gates 1 to 4</option>
              </select>
            </Field>
            <p className="text-xs text-muted-foreground">
              Gate 5, patient data leaving the studio, retracted citations, a locked preregistration and
              tasks for people always need you.
            </p>
          </div>
        </div>
      </details>

      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={!name.trim() || createM.isPending}
          data-testid="create-project-submit"
        >
          {createM.isPending ? "Creating..." : "Create project"}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

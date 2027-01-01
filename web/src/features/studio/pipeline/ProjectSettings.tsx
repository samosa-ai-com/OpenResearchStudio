import { useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { pushToast } from "@/components/ui/toast";
import { humanizeGate, STAGE_LABELS } from "@/lib/labels";
import { useDialog } from "@/lib/useDialog";
import { FALLBACK_DOMAIN_PACKS } from "../domainPackDefaults";
import { studioApi, type DomainPackInfo, type ProjectSummary } from "../studioApi";
import { Field, selectClass } from "./Field";

const DELEGABLE_GATES = ["gate_1_direction", "gate_2_data_prereg", "gate_3_analysis_lock", "gate_4_journal"];

type AutonomyMode = NonNullable<ProjectSummary["autonomy_mode"]>;

const SIGNERS: Array<{ mode: AutonomyMode; label: string; about: string }> = [
  { mode: "supervised", label: "I sign every gate", about: "Agents stop at each gate and wait for you." },
  {
    mode: "autopilot_to_submission",
    label: "Agents may pass gates 1 to 4",
    about: "They stop at gate 5, the sign-off before submission.",
  },
  { mode: "delegated_gates", label: "Agents may pass only the gates I choose", about: "" },
];

function WhoSigns({ project, onChanged }: { project: ProjectSummary; onChanged: () => void }) {
  const savedMode = project.autonomy_mode ?? "supervised";
  const savedGates = savedMode === "delegated_gates" ? (project.delegated_gates ?? []) : [];
  const [mode, setMode] = useState<AutonomyMode>(savedMode);
  const [gates, setGates] = useState<string[]>(savedGates);

  const autonomyM = useMutation({
    mutationFn: () =>
      studioApi.put(`/projects/${project.slug}/autonomy`, {
        // Handing over no gate at all is the same as signing every one.
        autonomy_mode: mode === "delegated_gates" && gates.length === 0 ? "supervised" : mode,
        delegated_gates:
          mode === "autopilot_to_submission" ? DELEGABLE_GATES : mode === "delegated_gates" ? gates : [],
        actor: "human",
      }),
    onSuccess: () => {
      if (mode === "delegated_gates" && gates.length === 0) {
        setMode("supervised");
      }
      pushToast("Saved who signs the gates");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const effectiveMode =
    mode === "delegated_gates" && gates.length === 0 ? "supervised" : mode;
  const changed =
    effectiveMode !== savedMode ||
    (effectiveMode === "delegated_gates" &&
      [...gates].sort().join() !== [...savedGates].sort().join());

  return (
    <fieldset data-testid="autonomy-policy-card" className="space-y-2">
      <legend className="pb-2 text-xs font-medium text-foreground">Who signs the gates</legend>
      {SIGNERS.map((option) => (
        <div key={option.mode}>
          <label className="flex cursor-pointer items-start gap-2.5 text-sm">
            <input
              type="radio"
              name="who-signs"
              checked={mode === option.mode}
              onChange={() => setMode(option.mode)}
              className="mt-1 accent-primary"
            />
            <span>
              {option.label}
              {option.about && (
                <span className="block text-xs text-muted-foreground">{option.about}</span>
              )}
            </span>
          </label>
          {option.mode === "delegated_gates" && mode === "delegated_gates" && (
            <div className="space-y-1 pl-7 pt-1.5">
              {DELEGABLE_GATES.map((key) => (
                <label key={key} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={gates.includes(key)}
                    onChange={(e) =>
                      setGates((prev) =>
                        e.target.checked ? [...prev, key] : prev.filter((gate) => gate !== key)
                      )
                    }
                    className="accent-primary"
                  />
                  {humanizeGate(key)}
                </label>
              ))}
            </div>
          )}
        </div>
      ))}
      <p className="text-sm text-muted-foreground">
        Gate 5 and anything with patient data always need you.
      </p>
      <Fold title="What else agents cannot do">
        <ul className="divide-y divide-border border-y border-border">
          {[
            "Pass a gate before its files exist",
            "Send patient data out of the studio",
            "Accept a retracted citation",
            "Change a locked preregistration",
            "Tick off tasks that are yours",
          ].map((line) => (
            <li key={line} className="py-1.5">
              {line}
            </li>
          ))}
        </ul>
      </Fold>
      {changed && (
        <Button size="sm" disabled={autonomyM.isPending} onClick={() => autonomyM.mutate()}>
          Save who signs
        </Button>
      )}
    </fieldset>
  );
}

/** Things about a project that are set once and rarely changed. */
export function ProjectSettings({
  project,
  onClose,
  onChanged,
}: {
  project: ProjectSummary;
  onClose: () => void;
  onChanged: () => void;
}) {
  const dialogRef = useDialog({ open: true, onClose });
  const packsQ = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () => studioApi.get<{ domain_packs: DomainPackInfo[] }>("/domain-packs"),
  });
  const remote = packsQ.data?.domain_packs;
  const packs = remote && remote.length > 0 ? remote : FALLBACK_DOMAIN_PACKS;
  const active = packs.filter((pack) => pack.enabled !== false);
  const others = packs.filter((pack) => pack.enabled === false);
  const subject = project.domain_pack ?? "biomedical-engineering";
  const blended = project.secondary_domain_packs ?? [];
  const known = subject === "general" || packs.some((pack) => pack.id === subject);

  const updateM = useMutation({
    mutationFn: (payload: {
      rigor_mode?: string;
      current_phase?: string;
      domain_pack?: string;
      secondary_domain_packs?: string[];
    }) => studioApi.patch(`/projects/${project.slug}`, payload),
    onSuccess: () => {
      pushToast("Saved project settings");
      onChanged();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-settings-title"
        className="flex max-h-full w-full max-w-xl flex-col rounded-xl border border-border bg-card text-card-foreground shadow-2xl focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id="project-settings-title" className="text-base font-semibold">
              Project settings
            </h2>
            <p className="break-words text-xs text-muted-foreground">{project.name}</p>
          </div>
          <Button size="icon" variant="ghost" aria-label="Close" className="-mr-2 -mt-1.5" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="min-h-0 space-y-5 overflow-y-auto px-5 py-4">
          <Field label="Subject">
            <select
              data-testid="pipeline-domain-pack-select"
              value={subject}
              onChange={(e) => updateM.mutate({ domain_pack: e.target.value })}
              className={selectClass}
            >
              <optgroup label="Your fields">
                {active.map((pack) => (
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
              {!known && <option value={subject}>{subject}</option>}
            </select>
          </Field>

          <fieldset>
            <legend className="pb-1.5 text-xs font-medium text-foreground">Also draw on</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-1.5">
              {packs
                .filter(
                  (pack) =>
                    pack.id !== subject && (pack.enabled !== false || blended.includes(pack.id))
                )
                .map((pack) => (
                  <label key={pack.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      data-testid={`pipeline-secondary-pack-${pack.id}`}
                      checked={blended.includes(pack.id)}
                      disabled={updateM.isPending}
                      onChange={(e) =>
                        updateM.mutate({
                          secondary_domain_packs: e.target.checked
                            ? [...blended, pack.id]
                            : blended.filter((id) => id !== pack.id),
                        })
                      }
                      className="accent-primary"
                    />
                    {pack.short_label || pack.label}
                  </label>
                ))}
            </div>
          </fieldset>

          <Field label="How strict the gates are">
            <select
              value={project.rigor_mode ?? "standard"}
              onChange={(e) => updateM.mutate({ rigor_mode: e.target.value })}
              className={selectClass}
            >
              <option value="exploratory">Exploratory: only gates 3 and 5 are required</option>
              <option value="standard">Standard: gate 4 is only a recommendation</option>
              <option value="preregistered_clinical">Preregistered clinical: all five gates are required</option>
            </select>
          </Field>

          <Field label="Phase">
            <select
              value={project.current_phase}
              onChange={(e) => updateM.mutate({ current_phase: e.target.value })}
              className={selectClass}
            >
              {Object.entries(STAGE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>

          <WhoSigns
            // Start over from what was saved whenever that changes.
            key={`${project.autonomy_mode}:${project.delegated_gates?.join()}`}
            project={project}
            onChanged={() => {
              // The save button goes away now, and would take the focus with it.
              dialogRef.current?.focus();
              onChanged();
            }}
          />

          {project.root_path && (
            <div className="space-y-1 text-xs">
              <div className="font-medium text-foreground">Folder</div>
              <p className="break-all font-mono text-muted-foreground">{project.root_path}</p>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ActionsMenu, type MenuAction } from "@/components/ui/ActionsMenu";
import { Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { SkillDetailDrawer } from "../SkillDetailDrawer";
import { studioApi } from "../studioApi";
import { useFieldName } from "./hooks";
import type { SkillRow } from "./types";

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Only what sets a skill apart from the others. Nearly all are on, in English and passed their audit. */
function Exceptions({ skill }: { skill: SkillRow }) {
  return (
    <>
      {!skill.enabled && <Tag>Off</Tag>}
      {skill.language && skill.language !== "en" && <Tag>{languageName(skill.language)}</Tag>}
      {skill.audit_status === "patched" && (
        <Status tone="warning" title={skill.audit_notes}>
          Audit warning
        </Status>
      )}
      {skill.audit_status === "quarantined" && (
        <Status tone="danger" title={skill.audit_notes || "Agents cannot load it"}>
          Quarantined
        </Status>
      )}
    </>
  );
}

/** Skills as a list. The box turns a skill on or off, the name opens it. */
export function SkillList({
  skills,
  selection,
  actionsFor,
}: {
  skills: SkillRow[];
  /** While several skills are being picked, the boxes pick instead. */
  selection?: { ids: ReadonlySet<string>; toggle: (id: string) => void };
  actionsFor?: (skill: SkillRow) => MenuAction[];
}) {
  const qc = useQueryClient();
  const fieldName = useFieldName();
  const [openSkill, setOpenSkill] = useState<SkillRow | null>(null);

  const toggleM = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      studioApi.patch<{ id: string; enabled: boolean }>(`/skills/${encodeURIComponent(id)}`, {
        enabled,
      }),
    onSuccess: (res) => {
      setOpenSkill((was) => (was?.id === res.id ? { ...was, enabled: res.enabled } : was));
      void qc.invalidateQueries({ queryKey: ["studio", "skill-detail", res.id] });
      void qc.invalidateQueries({ queryKey: ["studio", "skills"] });
      void qc.invalidateQueries({ queryKey: ["studio", "custom-skills"] });
      pushToast(res.enabled ? "Skill turned on" : "Skill turned off");
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });
  const busyId = toggleM.isPending ? toggleM.variables.id : null;

  return (
    <>
      <ul className="divide-y divide-border border-y border-border">
        {skills.map((skill) => {
          const picked = selection?.ids.has(skill.id) ?? false;
          return (
            <li
              key={skill.id}
              className={cn("flex items-center gap-3 py-1", picked && "bg-primary/10")}
            >
              <label
                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center"
                title={selection ? undefined : skill.enabled ? "Turn off" : "Turn on"}
              >
                <input
                  type="checkbox"
                  checked={selection ? picked : skill.enabled}
                  disabled={!selection && busyId === skill.id}
                  aria-label={selection ? `Select ${skill.name}` : `Use ${skill.name}`}
                  onChange={() =>
                    selection
                      ? selection.toggle(skill.id)
                      : toggleM.mutate({ id: skill.id, enabled: !skill.enabled })
                  }
                  className="h-4 w-4 cursor-pointer accent-primary"
                />
              </label>
              <button
                type="button"
                onClick={() => setOpenSkill(skill)}
                className="group min-w-0 flex-1 rounded-md py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex flex-wrap items-center gap-x-2.5">
                  <span
                    className={cn(
                      "min-w-0 truncate text-sm font-medium group-hover:underline",
                      skill.enabled ? "text-foreground" : "text-muted-foreground"
                    )}
                  >
                    {skill.name}
                  </span>
                  <Exceptions skill={skill} />
                </span>
                {skill.description && (
                  <span className="block max-w-[80ch] truncate text-sm text-muted-foreground">
                    {skill.description}
                  </span>
                )}
              </button>
              <span className="hidden w-36 shrink-0 truncate text-sm text-muted-foreground md:block">
                {fieldName(skill.domain)}
              </span>
              {actionsFor && (
                <ActionsMenu label={`Actions for ${skill.name}`} actions={actionsFor(skill)} />
              )}
            </li>
          );
        })}
      </ul>
      <SkillDetailDrawer
        skillId={openSkill?.id ?? null}
        open={openSkill !== null}
        onClose={() => setOpenSkill(null)}
        onToggleEnabled={(id, enabled) => toggleM.mutate({ id, enabled })}
        togglingEnabled={busyId !== null && busyId === openSkill?.id}
        initialMeta={openSkill ?? undefined}
      />
    </>
  );
}

export function SkillListSkeleton() {
  return (
    <div className="divide-y divide-border border-y border-border" aria-busy="true">
      {Array.from({ length: 8 }, (_, idx) => (
        <div key={idx} className="h-14 animate-pulse bg-muted/30" />
      ))}
    </div>
  );
}

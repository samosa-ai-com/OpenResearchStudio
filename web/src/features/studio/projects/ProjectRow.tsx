import { useState } from "react";
import { Link } from "react-router-dom";
import { Archive, ArchiveRestore, Pencil, Trash2 } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import {
  describePhaseDrift,
  humanizeAutonomyMode,
  humanizeGate,
  humanizeStage,
  plural,
} from "@/lib/labels";
import { cn } from "@/lib/utils";
import { Field } from "../pipeline/Field";
import { StageBar } from "../pipeline/StageBar";
import { studioApi, type ProjectSummary } from "../studioApi";
import { useProjectChange } from "./useProjectChange";

const DATA_TIERS: Record<string, { label: string; about: string }> = {
  public: {
    label: "Public data",
    about: "Cloud and local models may read it.",
  },
  deidentified: {
    label: "De-identified data",
    about: "Checked for personal details. Local models and cloud services that keep nothing may read it.",
  },
  "restricted-phi": {
    label: "Restricted patient data",
    about: "Agents cannot send it out. Only local models or services under a BAA may read it.",
  },
};

/** "1 task for you, 2 for agents" */
function describeTasks(p: ProjectSummary): string {
  const counts: Array<[number, string]> = [
    [p.pending_human_tasks, "for you"],
    [p.pending_joint_tasks ?? 0, "to do together"],
    [p.pending_ai_tasks, "for agents"],
  ];
  return counts
    .filter(([count]) => count > 0)
    .map(([count, who], idx) => `${idx === 0 ? plural(count, "task") : count} ${who}`)
    .join(", ");
}

function EditProject({ project, onClose }: { project: ProjectSummary; onClose: () => void }) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? "");
  const saveM = useProjectChange(
    () =>
      studioApi.patch<{ project: ProjectSummary }>(`/projects/${encodeURIComponent(project.slug)}`, {
        name: name.trim(),
        description: description.trim(),
      }),
    { message: (r) => `Updated ${r.project.name}`, onDone: onClose }
  );
  return (
    <form
      aria-label={`Edit ${project.name}`}
      className="grid max-w-3xl gap-3 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) saveM.mutate(undefined);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <Field label="Project Name">
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Brief">
        <Input value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!name.trim() || saveM.isPending}>
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function DeleteProject({ project, onClose }: { project: ProjectSummary; onClose: () => void }) {
  const [filesToo, setFilesToo] = useState(false);
  const deleteM = useProjectChange(
    () =>
      studioApi.del<{ deleted: string; files_deleted: boolean }>(
        `/projects/${encodeURIComponent(project.slug)}?delete_files=${filesToo}`
      ),
    {
      message: (r) =>
        r.files_deleted
          ? "Deleted the project and its folder"
          : "Removed the project from the studio. Its folder is still on disk.",
      onDone: onClose,
    }
  );
  return (
    <div
      role="group"
      aria-label={`Delete ${project.name}`}
      className="mt-4 max-w-3xl space-y-3 rounded-lg border border-danger-fill/40 bg-danger-fill/5 p-4 text-sm"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <p className="font-medium text-foreground">Remove {project.name} from the studio?</p>
      <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
        <input
          type="checkbox"
          checked={filesToo}
          onChange={(e) => setFilesToo(e.target.checked)}
          className="accent-danger"
        />
        Also delete its folder from this computer. This cannot be undone.
      </label>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="destructive"
          disabled={deleteM.isPending}
          onClick={() => deleteM.mutate(undefined)}
        >
          {filesToo ? "Delete project and folder" : "Remove project"}
        </Button>
        <Button autoFocus size="sm" variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** What waits for a person in this project, each leading to the place where it is settled. */
function NextSteps({ project: p, overview }: { project: ProjectSummary; overview: string }) {
  const drift = p.phase_drift?.out_of_sync && !p.phase_drift.acknowledged ? p.phase_drift : null;
  const pivots = p.pending_pivots_count ?? 0;
  const blocked = p.blocked_tasks_count ?? 0;
  const tasks = describeTasks(p);
  const link = cn(factLinkClass, "w-fit text-warning");
  const waiting = p.pending_gate || pivots > 0 || drift || tasks || blocked > 0;

  return (
    <div className="flex flex-col gap-1">
      {p.pending_gate && (
        <Link to={`${overview}?gate=${encodeURIComponent(p.pending_gate)}`} className={link}>
          <Status tone="warning">{humanizeGate(p.pending_gate, true)} needs your review</Status>
        </Link>
      )}
      {pivots > 0 && (
        <Link to={overview} className={link}>
          <Status tone="warning">{plural(pivots, "study pivot")} to decide</Status>
        </Link>
      )}
      {drift && (
        <Link to={overview} className={link} title={describePhaseDrift(drift)}>
          <Status tone="warning">
            {drift.bypassed_gates.length > 0 ? "Gates bypassed" : "Phase behind work"}
          </Status>
        </Link>
      )}
      {blocked > 0 && <Status tone="danger">{plural(blocked, "task")} blocked</Status>}
      {tasks && <span className="text-xs text-muted-foreground">{tasks}</span>}
      {!waiting && <span className="text-xs text-muted-foreground">Nothing is waiting for you</span>}
    </div>
  );
}

export function ProjectRow({
  project: p,
  fieldName,
}: {
  project: ProjectSummary;
  fieldName: (id: string) => string;
}) {
  const [doing, setDoing] = useState<"edit" | "delete" | null>(null);
  const archived = p.workflow_status === "archived";
  const base = `/projects/${encodeURIComponent(p.slug)}`;
  const archiveM = useProjectChange(
    () =>
      studioApi.patch<{ project: ProjectSummary }>(base, {
        workflow_status: archived ? "active" : "archived",
      }),
    {
      message: (r) => `${archived ? "Restored" : "Archived"} ${r.project.name}`,
      onDone: () => setDoing(null),
    }
  );

  if (doing === "edit") {
    return (
      <li>
        <EditProject project={p} onClose={() => setDoing(null)} />
      </li>
    );
  }

  return (
    <li className="py-5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-3 md:grid-cols-[minmax(0,1fr)_16rem_auto] md:gap-x-10">
        <div className="min-w-0 space-y-1.5">
          <h2 className="break-words text-lg font-semibold leading-snug">
            <Link
              to={`${base}/pipeline`}
              className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {p.name}
            </Link>
          </h2>
          {p.description && (
            <p className="line-clamp-2 max-w-[65ch] text-sm text-muted-foreground">
              {p.description}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {archived && <Tag>Archived</Tag>}
            {p.domain_pack && (
              <Tag data-testid={`project-domain-badge-${p.slug}`}>{fieldName(p.domain_pack)}</Tag>
            )}
            {(p.secondary_domain_packs ?? []).map((id) => (
              <Tag key={id} data-testid={`project-secondary-badge-${p.slug}-${id}`}>
                + {fieldName(id)}
              </Tag>
            ))}
            {p.data_tiers.map((tier) => (
              <Tag key={tier} title={DATA_TIERS[tier]?.about}>
                {DATA_TIERS[tier]?.label ?? `${tier} data`}
              </Tag>
            ))}
            {p.autonomy_mode && p.autonomy_mode !== "supervised" && (
              <Tag>{humanizeAutonomyMode(p.autonomy_mode)}</Tag>
            )}
            {p.open_comments_count > 0 && (
              <Tag>
                <Link to={`${base}/files`} className={cn(factLinkClass, "hover:text-foreground")}>
                  {plural(p.open_comments_count, "open comment")}
                </Link>
              </Tag>
            )}
          </div>
        </div>

        <div className="space-y-2 max-md:col-span-2">
          <StageBar phase={p.current_phase} drift={p.phase_drift} />
          <p className="text-sm font-medium text-foreground">{humanizeStage(p.current_phase)}</p>
          <NextSteps project={p} overview={`${base}/pipeline`} />
        </div>

        <ActionsMenu
          label={`Actions for ${p.name}`}
          className="-mt-0.5 max-md:col-start-2 max-md:row-start-1"
          actions={[
            { label: "Edit", Icon: Pencil, onSelect: () => setDoing("edit") },
            {
              label: archived ? "Restore" : "Archive",
              Icon: archived ? ArchiveRestore : Archive,
              disabled: archiveM.isPending,
              onSelect: () => archiveM.mutate(undefined),
            },
            { label: "Delete…", Icon: Trash2, danger: true, onSelect: () => setDoing("delete") },
          ]}
        />
      </div>
      {doing === "delete" && <DeleteProject project={p} onClose={() => setDoing(null)} />}
    </li>
  );
}

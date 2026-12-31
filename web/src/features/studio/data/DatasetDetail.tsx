import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { askForText, askToConfirm } from "@/components/ui/ask";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { TextButton } from "@/components/ui/listParts";
import { RemovableChip, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { PRIVACY_TIER_LABELS, PRIVACY_TIER_NOTES } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { agentPrompts } from "../agentPrompts";
import { Field, selectClass } from "../pipeline/Field";
import { studioApi, type DatasetItem, type ProjectSummary } from "../studioApi";
import { Columns } from "./Columns";
import { Findings } from "./Findings";
import { projectsOf, refreshDatasets } from "./helpers";
import type { PilotReport, PrivacyTier } from "./types";

export function DatasetDetail({
  dataset: ds,
  projects,
  slug,
  report,
  onReport,
  onRemoved,
}: {
  dataset: DatasetItem;
  projects: ProjectSummary[];
  slug?: string;
  report?: PilotReport;
  onReport: (report: PilotReport) => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const [fullscreen, setFullscreen] = useState(false);

  const columns = ds.schema.columns ?? [];
  const rows = ds.schema.sample_rows ?? [];
  const columnTags = ds.column_tags ?? {};
  const isLinked = ds.storage_mode.toLowerCase().includes("link");
  const linkedProjects = projectsOf(ds, projects);
  const promptSlug = slug ?? linkedProjects.find((p) => p.slug)?.slug ?? "workspace";
  const availableProjects = projects.filter(
    (p) => !ds.projects.some((link) => link.project_id === p.id)
  );

  const kindM = useMutation({
    mutationFn: ({ tier, rationale }: { tier: PrivacyTier; rationale: string }) =>
      studioApi.patch<{ dataset: DatasetItem }>(`/datasets/${ds.id}`, {
        privacy_tier: tier,
        rationale,
      }),
    onSuccess: () => {
      pushToast("Saved");
      refreshDatasets(qc);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const attachM = useMutation({
    mutationFn: (projectId: string) =>
      studioApi.post(`/datasets/${ds.id}/projects`, { project_id: projectId, role: "primary" }),
    onSuccess: (_, projectId) => {
      pushToast(
        `Added to ${projects.find((p) => p.id === projectId)?.name ?? projectId}`
      );
      refreshDatasets(qc);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const detachM = useMutation({
    mutationFn: (project: { id: string; name: string }) =>
      studioApi.del(`/datasets/${ds.id}/projects/${project.id}`),
    onSuccess: (_, project) => {
      pushToast(`Taken out of ${project.name}`);
      refreshDatasets(qc);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const pilotM = useMutation({
    mutationFn: () =>
      studioApi.post<{ dataset_id: string; report: PilotReport }>(`/datasets/${ds.id}/pilot`),
    onSuccess: (res) => onReport(res.report),
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const rescanM = useMutation({
    mutationFn: () => studioApi.post(`/datasets/${ds.id}/rescan`, {}),
    onSuccess: () => {
      pushToast("Checked again");
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const removeM = useMutation({
    mutationFn: () => studioApi.del(`/datasets/${ds.id}`),
    onSuccess: () => {
      pushToast(`Removed ${ds.name}`);
      refreshDatasets(qc);
      onRemoved();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const changeKind = async (next: PrivacyTier) => {
    let rationale = "";
    if (ds.privacy_tier === "restricted-phi" && next !== "restricted-phi") {
      const answer = await askForText({
        title: `"${ds.name}" is not patient data?`,
        body: "Cloud agents may then see its rows. Your reason is kept in the log.",
        input: { label: "Reason (optional)" },
        confirmLabel: "Change",
        danger: true,
      });
      if (answer === null) return;
      rationale = answer;
    }
    kindM.mutate({ tier: next, rationale });
  };

  const confirmRemove = async () => {
    const yes = await askToConfirm({
      title: `Remove "${ds.name}" from the studio?`,
      body: "It also leaves its projects. No files are deleted.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (yes) removeM.mutate();
  };

  const previewTable = (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs tabular-nums">
        <thead>
          <tr className="border-b border-border">
            {columns.map((column) => {
              const tag = columnTags[column] ?? "safe";
              return (
                <th
                  key={column}
                  scope="col"
                  className="whitespace-nowrap px-3 py-2 text-left align-top text-xs font-medium text-foreground"
                >
                  <div className="flex flex-col items-start gap-1">
                    <span>{column}</span>
                    {tag === "phi" && <Status tone="danger">Patient data</Status>}
                    {tag === "quasi-id" && (
                      <Status tone="warning">Could help identify someone</Status>
                    )}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  className="whitespace-nowrap px-3 py-1.5 font-mono text-xs text-foreground"
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const qualityTone =
    report?.recommendation === "go"
      ? "success"
      : report?.recommendation === "caution"
        ? "warning"
        : "danger";
  const qualityLabel =
    report?.recommendation === "go"
      ? "Ready to use"
      : report?.recommendation === "caution"
        ? "Use with care"
        : "Not ready";

  return (
    <section aria-label={ds.name} className="space-y-6 px-3 pb-6 pt-3 sm:pl-[2.375rem]">
      {ds.phi_findings.length > 0 && <Findings dataset={ds} />}

      <div className="space-y-2">
        {columns.length > 0 ? (
          <>
            {previewTable}
            <TextButton onClick={() => setFullscreen(true)}>Open full screen</TextButton>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            There is no preview for this kind of file.
          </p>
        )}
      </div>

      {columns.length > 0 && <Columns dataset={ds} />}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Field label="Kind of data">
            <select
              value={ds.privacy_tier}
              disabled={kindM.isPending}
              onChange={(e) => void changeKind(e.target.value as PrivacyTier)}
              className={selectClass}
            >
              {Object.entries(PRIVACY_TIER_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <p className="text-xs text-muted-foreground">{PRIVACY_TIER_NOTES[ds.privacy_tier]}</p>
        </div>

        {/* Not a <label>: a click on it would press the first button inside. */}
        <div role="group" aria-label="Projects" className="space-y-1">
          <p className="text-xs font-medium text-foreground">Projects</p>
          <div className="flex min-h-9 flex-wrap items-center gap-2">
            {linkedProjects.map((project) => (
              <RemovableChip
                key={project.id}
                removeLabel={`Take out of ${project.name}`}
                onRemove={() => detachM.mutate(project)}
              >
                {project.name}
              </RemovableChip>
            ))}
            {availableProjects.length > 0 && (
              <select
                aria-label="Add to a project"
                value=""
                disabled={attachM.isPending}
                onChange={(e) => {
                  if (e.target.value) attachM.mutate(e.target.value);
                }}
                className={cn(selectClass, "w-auto min-w-0 max-w-full")}
              >
                <option value="">Add to a project...</option>
                {availableProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pilotM.isPending}
            onClick={() => pilotM.mutate()}
          >
            Check the quality
          </Button>
          <AgentPromptButton
            prompt={agentPrompts.gradeDataset(promptSlug, ds.name)}
            label="Ask your agent to check it"
            size="sm"
          />
        </div>
        {report && (
          <div className="space-y-1.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Status tone={qualityTone}>{qualityLabel}</Status>
              <Tag>{report.feasibility_score} of 100</Tag>
            </div>
            <p>
              {report.sampled_rows} rows and {report.column_count} columns checked,{" "}
              {report.missing_pct}% missing
            </p>
            {report.warnings.length > 0 && (
              <ul className="divide-y divide-border">
                {report.warnings.map((warning, idx) => (
                  <li key={idx} className="py-1.5 text-sm text-warning">
                    {warning}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <Fold title="Details" hint="where it is kept, checksum">
        <div className="space-y-3 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">Kept</p>
            <p>{isLinked ? "The original stays in its folder" : "A copy in the studio"}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Folder or file</p>
            <p className="break-all font-mono text-xs">{ds.local_path}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Checksum</p>
            <p className="break-all font-mono text-xs">{ds.sha256_root}</p>
          </div>
          <TextButton
            disabled={rescanM.isPending}
            onClick={() => rescanM.mutate()}
          >
            Look for patient data again
          </TextButton>
        </div>
      </Fold>

      <div>
        <TextButton
          className="text-danger"
          disabled={removeM.isPending}
          onClick={() => void confirmRemove()}
        >
          Remove from the studio
        </TextButton>
      </div>

      <FullscreenModal
        open={fullscreen}
        title={ds.name}
        onClose={() => setFullscreen(false)}
        bodyClassName="ors-scroll overflow-auto p-5 text-xs"
      >
        {previewTable}
      </FullscreenModal>
    </section>
  );
}

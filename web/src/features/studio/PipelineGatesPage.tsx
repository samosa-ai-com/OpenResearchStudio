import { useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Settings2 } from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/status";
import { humanizeStage } from "@/lib/labels";
import { agentPrompts } from "./agentPrompts";
import { GateList } from "./pipeline/GateList";
import { GateReview } from "./pipeline/GateReview";
import { Lifecycle } from "./pipeline/Lifecycle";
import { Notices } from "./pipeline/Notices";
import { Pivots } from "./pipeline/Pivots";
import { Plan } from "./pipeline/Plan";
import { ProjectRecord } from "./pipeline/ProjectRecord";
import { ProjectSettings } from "./pipeline/ProjectSettings";
import type { ProjectDetail } from "./pipeline/types";
import { useProjectRefresh } from "./pipeline/useProjectRefresh";
import { studioApi } from "./studioApi";

function ProjectOverview({ slug }: { slug: string }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The address changes a moment after the reload, so the gate just decided is also kept here.
  const [decidedGate, setDecidedGate] = useState<string | null>(null);
  const refresh = useProjectRefresh(slug);
  const detailQ = useQuery({
    queryKey: ["studio", "project", slug],
    queryFn: () => studioApi.get<ProjectDetail>(`/projects/${slug}`),
  });

  const d = detailQ.data;
  // The gate in the address, or else the one that waits for a person.
  const wanted = searchParams.get("gate") ?? decidedGate;
  const gate =
    d?.gates.find((g) => g.gate_key === wanted) ??
    d?.gates.find((g) => g.status === "pending") ??
    d?.gates.find((g) => g.status === "revision_requested");

  // Choosing a gate further down leads up to its review, and so does signing one: its buttons go away.
  const goToReview = useRef(false);
  useEffect(() => {
    if (!goToReview.current) return;
    goToReview.current = false;
    document.getElementById("gate-review-title")?.focus();
  });

  if (!d) {
    if (detailQ.isPending) {
      return (
        <div className="space-y-6" aria-busy="true">
          <div className="space-y-2">
            <Skeleton className="h-7 w-48" />
            <Skeleton className="h-4 w-2/3" />
          </div>
          <Skeleton className="h-72 w-full rounded-lg" />
          <Skeleton className="h-52 w-full rounded-lg" />
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <AlertCircle className="h-8 w-8 text-danger" aria-hidden="true" />
        <p className="text-sm font-medium">Unable to load this project</p>
        <p className="text-xs text-muted-foreground">
          {detailQ.error instanceof Error
            ? detailQ.error.message
            : "Check that the project exists and the studio is running."}
        </p>
        <Button variant="outline" size="sm" onClick={() => void detailQ.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const { project } = d;
  const drift = d.phase_drift ?? project.phase_drift ?? null;
  const openGate = gate?.gate_key ?? null;
  const openReview = () => {
    goToReview.current = true;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-80 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
          {project.description && (
            <p className="max-w-3xl text-sm text-muted-foreground">{project.description}</p>
          )}
          <div className="flex flex-wrap items-center gap-x-2">
            <Tag>Phase: {humanizeStage(project.current_phase)}</Tag>
            {project.workflow_status !== "active" && (
              <Tag className="capitalize">{project.workflow_status}</Tag>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.manageGates(slug)}
            label="Ask Agent to Check Gates"
            testId="ask-agent-manage-gates"
          />
          <Button variant="outline" onClick={() => setSettingsOpen(true)}>
            <Settings2 className="h-4 w-4" aria-hidden="true" />
            Project settings
          </Button>
        </div>
      </div>

      <Lifecycle
        phase={project.current_phase}
        drift={drift}
        gateStatus={new Map(d.gates.map((g) => [g.gate_key, g.status]))}
        openGate={openGate}
        onOpenGate={openReview}
      />

      {gate && (
        <GateReview
          key={gate.gate_key}
          slug={slug}
          gate={gate}
          currentPhase={project.current_phase}
          onDecided={() => {
            // Stay on this gate, so that the signed decision is there to see.
            setDecidedGate(gate.gate_key);
            setSearchParams({ gate: gate.gate_key }, { replace: true });
            openReview();
            refresh();
          }}
        />
      )}

      <Notices
        slug={slug}
        projectId={project.id}
        drift={drift}
        revisions={d.revisions}
        onChanged={refresh}
      />

      <GateList gates={d.gates} openGate={openGate} onOpenGate={openReview} />
      <Plan slug={slug} phase={project.current_phase} onChanged={refresh} />
      <Pivots slug={slug} revisions={d.revisions} onChanged={refresh} />
      <ProjectRecord
        slug={slug}
        commits={d.commits}
        batches={d.batches ?? []}
        onChanged={refresh}
      />

      {settingsOpen && (
        <ProjectSettings
          project={project}
          onClose={() => setSettingsOpen(false)}
          onChanged={refresh}
        />
      )}
    </div>
  );
}

export default function PipelineGatesPage() {
  const { slug = "" } = useParams();
  // A new project starts with everything as it was: no half-typed note carries over.
  return <ProjectOverview key={slug} slug={slug} />;
}

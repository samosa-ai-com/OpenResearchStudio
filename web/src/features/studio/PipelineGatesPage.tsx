import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { agentPrompts } from "./agentPrompts";
import { GateList } from "./pipeline/GateList";
import { GateReview } from "./pipeline/GateReview";
import { Lifecycle } from "./pipeline/Lifecycle";
import { Notices } from "./pipeline/Notices";
import { PhaseDriftBar } from "./pipeline/PhaseDriftBar";
import { Plan } from "./pipeline/Plan";
import { ProjectRecord } from "./pipeline/ProjectRecord";
import { ProjectSettings } from "./pipeline/ProjectSettings";
import { StudyChanges } from "./pipeline/StudyChanges";
import type { ProjectDetail } from "./pipeline/types";
import { useProjectRefresh } from "./pipeline/useProjectRefresh";
import { studioApi } from "./studioApi";

function ProjectOverview({ slug }: { slug: string }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The address changes a moment after the reload, so the gate just decided is also kept here.
  const [decidedGate, setDecidedGate] = useState<string | null>(null);
  const [rowToFocus, setRowToFocus] = useState<string | null>(null);
  const [reviewFocusKey, setReviewFocusKey] = useState<string | null>(null);
  const refresh = useProjectRefresh(slug);
  const detailQ = useQuery({
    queryKey: ["studio", "project", slug],
    queryFn: () => studioApi.get<ProjectDetail>(`/projects/${slug}`),
  });

  const d = detailQ.data;
  const pendingGate = d?.gates.find((g) => g.status === "pending") ?? null;
  const revisionGate = d?.gates.find((g) => g.status === "revision_requested") ?? null;
  const defaultGate = pendingGate ?? revisionGate;
  // The gate in the address, or else the one that waits for a person.
  const wanted = searchParams.get("gate") ?? decidedGate;
  const gate = d?.gates.find((g) => g.gate_key === wanted) ?? defaultGate ?? null;

  const openGate = gate?.gate_key ?? null;
  // Only the gate that waits for a person stays open by itself.
  const canClose = gate !== null && gate !== defaultGate;

  // Choosing a gate further down leads up to its review, and so does signing one: its buttons go away.
  useEffect(() => {
    if (!reviewFocusKey || openGate !== reviewFocusKey) return;
    setReviewFocusKey(null);
    document.getElementById("gate-review-title")?.focus();
  }, [reviewFocusKey, openGate]);

  useEffect(() => {
    if (!rowToFocus) return;
    const row = document.getElementById(`gate-row-${rowToFocus}`);
    setRowToFocus(null);
    row?.focus();
  }, [rowToFocus]);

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
      <LoadError
        what="this project"
        error={detailQ.error}
        onRetry={() => void detailQ.refetch()}
      />
    );
  }

  const { project } = d;
  const drift = d.phase_drift ?? project.phase_drift ?? null;

  const closeGate = () => {
    const closedKey = gate?.gate_key ?? null;
    setDecidedGate(null);
    const next = new URLSearchParams(searchParams);
    next.delete("gate");
    setSearchParams(next, { replace: true });
    if (defaultGate) {
      setReviewFocusKey(defaultGate.gate_key);
    } else if (closedKey) {
      setRowToFocus(closedKey);
    }
  };

  return (
    <div className="max-w-5xl space-y-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-80 space-y-1">
          <h1
            data-focus="page"
            tabIndex={-1}
            className="text-2xl font-semibold tracking-tight focus:outline-none"
          >
            Overview
          </h1>
          {project.description && (
            <p className="max-w-3xl text-sm text-muted-foreground">{project.description}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.manageGates(slug)}
            label="Ask your agent to check the gates"
            testId="ask-agent-manage-gates"
          />
          <Button variant="outline" onClick={() => setSettingsOpen(true)}>
            Project settings
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        <Lifecycle
          phase={project.current_phase}
          drift={drift}
          workflowStatus={project.workflow_status}
        />
        {drift?.out_of_sync && drift.acknowledged && (
          <PhaseDriftBar projectId={project.id} onChanged={refresh} />
        )}
      </div>

      {gate && (
        <GateReview
          key={gate.gate_key}
          slug={slug}
          gate={gate}
          currentPhase={project.current_phase}
          canClose={canClose}
          onClose={closeGate}
          onDecided={() => {
            // Stay on this gate, so that the signed decision is there to see.
            setDecidedGate(gate.gate_key);
            setSearchParams({ gate: gate.gate_key }, { replace: true });
            setReviewFocusKey(gate.gate_key);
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

      <GateList
        gates={d.gates}
        openGate={openGate}
        onOpenGate={(gateKey) => {
          setDecidedGate(null);
          setReviewFocusKey(gateKey);
        }}
      />
      <Plan slug={slug} phase={project.current_phase} onChanged={refresh} />
      <StudyChanges slug={slug} revisions={d.revisions} onChanged={refresh} />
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

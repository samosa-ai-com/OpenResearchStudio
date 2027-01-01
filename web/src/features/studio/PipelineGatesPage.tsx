import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  GitCommit,
  History,
  Inbox,
  RotateCcw,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { askToConfirm } from "@/components/ui/ask";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag, type StatusTone } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { pushToast } from "@/components/ui/toast";
import { humanizeAutonomyMode, humanizeGate, humanizeGateStatus, humanizeStage, plural } from "@/lib/labels";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { AutoLinkProjectFiles, ProjectFileLink } from "./AutoLinkProjectFiles";
import { GateReviewPacket } from "./GateReviewPacket";
import { GateSignOffSeal } from "./GateSignOffSeal";
import { studioApi, type DomainPackInfo, type PhaseDriftSummary, type ProjectSummary } from "./studioApi";

const FALLBACK_DOMAIN_PACKS: DomainPackInfo[] = [
  { id: "biomedical-engineering", label: "Biomedical Engineering & Clinical AI", short_label: "Biomedical", description: "" },
  { id: "mathematics", label: "Mathematics & Computational Theory", short_label: "Mathematics", description: "" },
  { id: "computer-science-ai", label: "Computer Science & AI/ML", short_label: "CS & AI/ML", description: "" },
  { id: "physics-and-engineering", label: "Physics & Applied Engineering", short_label: "Physics & Eng", description: "" },
];

interface GateRow {
  gate_key: string;
  title: string;
  status: string;
  unlocks_stage: string;
  summary: string;
  reviewer_note: string;
  decided_by: string | null;
  attestation_id: string | null;
  brief_path?: string;
  required_artifacts?: string[];
  missing_checks?: string[];
}

interface TaskRow {
  id: string;
  title: string;
  description?: string;
  owner: string;
  phase: string;
  category: string;
  status: string;
  checklist?: Array<{ text?: string; label?: string; done?: boolean }>;
}

interface CommitRow {
  sha: string;
  short_sha: string;
  subject: string;
  date: string;
  agent_role: string;
  phase: string;
}

interface CommitDetail {
  sha: string;
  summary: string;
  stat: string;
}

interface BatchQcRow {
  id: string;
  batch_label: string;
  record_count: number;
  qc_status: string;
  metrics: Record<string, unknown>;
  anomalies: string[];
  advice_markdown: string;
  created_at: string;
}

interface ProvenanceSnapshot {
  id: string;
  trigger: string;
  root_hash: string;
  git_commit_sha: string | null;
  file_count: number;
  dir_count: number;
  bytes_hashed: number;
  note: string;
  created_at: string;
}

const GATE_STATUS_TONE: Record<string, StatusTone> = {
  approved: "success",
  delegated_approved: "success",
  waived: "info",
  pending: "warning",
  revision_requested: "warning",
  rejected: "danger",
};

const LIFECYCLE_STAGES = [
  { key: "init", label: "Init", phases: ["init"], gateAfter: null },
  { key: "lit", label: "Literature", phases: ["lit_review", "gap_hypothesis"], gateAfter: "gate_1_direction" },
  { key: "protocol", label: "Protocol", phases: ["study_and_protocol_design"], gateAfter: null },
  { key: "data", label: "Data", phases: ["data_discovery"], gateAfter: null },
  { key: "collect", label: "Collection", phases: ["live_data_collection"], gateAfter: "gate_2_data_prereg" },
  { key: "analysis", label: "Analysis", phases: ["full_analysis"], gateAfter: "gate_3_analysis_lock" },
  { key: "journal", label: "Journal", phases: ["journal_match"], gateAfter: "gate_4_journal" },
  { key: "draft", label: "Draft & Review", phases: ["drafting", "peer_review"], gateAfter: "gate_5_presubmission" },
  { key: "bundle", label: "Bundle", phases: ["submission_bundle"], gateAfter: null },
] as const;

export default function PipelineGatesPage() {
  const { slug } = useParams();
  const [searchParams] = useSearchParams();
  const focusedGateParam = searchParams.get("gate") ?? "";
  const qc = useQueryClient();
  const [gateNotes, setGateNotes] = useState<Record<string, string>>({});
  const [advanceOnApprove, setAdvanceOnApprove] = useState(true);
  const [toggledGates, setToggledGates] = useState<Record<string, boolean>>({});
  const [changingDecisionGates, setChangingDecisionGates] = useState<Record<string, boolean>>({});
  const [briefByGate, setBriefByGate] = useState<Record<string, boolean>>({});
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDesc, setTaskDesc] = useState("");
  const [taskOwner, setTaskOwner] = useState("human");
  const [taskPhase, setTaskPhase] = useState("");
  const [taskCategory, setTaskCategory] = useState("general");
  const [taskOwnerFilter, setTaskOwnerFilter] = useState<"all" | "my_turn" | "human" | "ai" | "joint">("all");
  const [taskStatusFilter, setTaskStatusFilter] = useState<string>("all");
  const [taskPhaseFilter, setTaskPhaseFilter] = useState<string>("all");
  const [taskSearch, setTaskSearch] = useState("");
  const [hideDoneTasks, setHideDoneTasks] = useState(false);
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [overrideOpenGates, setOverrideOpenGates] = useState<Record<string, boolean>>({});
  const [pivotChoiceById, setPivotChoiceById] = useState<Record<string, string>>({});
  const [customDelegatedGates, setCustomDelegatedGates] = useState<string[] | null>(null);
  const [pivotTitle, setPivotTitle] = useState("");
  const [pivotRationale, setPivotRationale] = useState("");
  const [pivotImpact, setPivotImpact] = useState("Class B");
  const [expandedCommitSha, setExpandedCommitSha] = useState<string | null>(null);
  const [commitDetails, setCommitDetails] = useState<Record<string, CommitDetail>>({});
  const [loadingCommitSha, setLoadingCommitSha] = useState<string | null>(null);
  const [telemetryTab, setTelemetryTab] = useState<"provenance" | "batches">("provenance");
  const [showProjectSettings, setShowProjectSettings] = useState(false);
  const [showAddTaskForm, setShowAddTaskForm] = useState(false);
  const [showLogPivotForm, setShowLogPivotForm] = useState(false);
  const [showRunsAndFigures, setShowRunsAndFigures] = useState(false);
  const [showGitHistory, setShowGitHistory] = useState(false);
  const [showAuditTelemetry, setShowAuditTelemetry] = useState(false);
  const [justApprovedGate, setJustApprovedGate] = useState<string | null>(null);
  const approvedSealTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (approvedSealTimerRef.current !== null) {
        window.clearTimeout(approvedSealTimerRef.current);
      }
    };
  }, []);

  const detailQ = useQuery({
    queryKey: ["studio", "project", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{
        project: ProjectSummary;
        gates: GateRow[];
        commits: CommitRow[];
        batches: BatchQcRow[];
        phase_drift?: PhaseDriftSummary;
        revisions: Array<{
          id: string;
          title: string;
          impact_class: string;
          status: string;
          rationale: string;
          options?: Array<{ label?: string; name?: string }>;
        }>;
      }>(`/projects/${slug}`),
  });

  const scrolledGateRef = useRef("");
  useEffect(() => {
    setGateNotes({});
    setToggledGates({});
    setChangingDecisionGates({});
    setBriefByGate({});
    setOverrideOpenGates({});
    setPivotChoiceById({});
    setCustomDelegatedGates(null);
    setTaskTitle("");
    setTaskDesc("");
    setTaskPhase("");
    setTaskOwnerFilter("all");
    setTaskStatusFilter("all");
    setTaskPhaseFilter("all");
    setTaskSearch("");
    setHideDoneTasks(false);
    setExpandedTaskIds({});
    setPivotTitle("");
    setPivotRationale("");
    setPivotImpact("Class B");
    setExpandedCommitSha(null);
    setCommitDetails({});
    scrolledGateRef.current = "";
  }, [slug]);

  const hasDetailData = Boolean(detailQ.data);
  useEffect(() => {
    if (!focusedGateParam) return;
    setToggledGates((prev) => ({ ...prev, [focusedGateParam]: true }));
    const targetKey = `${slug ?? ""}:${focusedGateParam}`;
    if (!hasDetailData || scrolledGateRef.current === targetKey) return;
    requestAnimationFrame(() => {
      const el = document.getElementById(`gate-card-${focusedGateParam}`);
      if (el && typeof el.scrollIntoView === "function") {
        scrolledGateRef.current = targetKey;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
  }, [focusedGateParam, slug, hasDetailData]);

  const tasksQ = useQuery({
    queryKey: ["studio", "tasks", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<{ tasks: TaskRow[] }>(`/projects/${slug}/tasks`),
  });

  const provenanceQ = useQuery({
    queryKey: ["studio", "provenance", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{ snapshots: ProvenanceSnapshot[] }>(`/projects/${slug}/provenance`),
  });

  const openRequestsQ = useQuery({
    queryKey: ["studio", "human-requests", "open", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{ requests: Array<{ id: string; title: string; kind: string }> }>(
        `/human-requests?status=open&project_id=${encodeURIComponent(slug ?? "")}`
      ),
  });
  const openReqs = openRequestsQ.data?.requests ?? [];

  const runsQ = useQuery({
    queryKey: ["studio", "runs", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<{ runs: Array<{ id: string; run_label: string; script_path: string; git_commit_sha?: string; metrics?: Record<string, unknown>; created_at: string }> }>(`/projects/${slug}/runs`),
  });

  const figuresQ = useQuery({
    queryKey: ["studio", "figures", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<{ figures: Array<{ id?: string; figure_label?: string; rel_path: string; caption?: string; sha256?: string }> }>(`/projects/${slug}/figures`),
  });

  const domainPacksQ = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () => studioApi.get<{ domain_packs: DomainPackInfo[] }>("/domain-packs"),
  });

  const availableDomainPacks = useMemo(() => {
    const remote = domainPacksQ.data?.domain_packs;
    const base = remote && remote.length > 0 ? remote : FALLBACK_DOMAIN_PACKS;
    return [
      ...base,
      { id: "general", label: "General / Interdisciplinary Research", short_label: "General", description: "" },
    ];
  }, [domainPacksQ.data?.domain_packs]);

  const decideM = useMutation({
    mutationFn: ({ gateKey, decision }: { gateKey: string; decision: string }) =>
      studioApi.post(`/projects/${slug}/gates/${gateKey}/decide`, {
        decision,
        reviewer: "human",
        note: gateNotes[gateKey] ?? "",
        advance_to_stage: advanceOnApprove && (decision === "approved" || decision === "waived"),
      }),
    onSuccess: (_, vars) => {
      pushToast(`Gate ${vars.gateKey}: ${vars.decision} (HMAC-signed + snapshot)`);
      setGateNotes((prev) => ({ ...prev, [vars.gateKey]: "" }));
      setChangingDecisionGates((prev) => ({ ...prev, [vars.gateKey]: false }));
      if (vars.decision === "approved") {
        setJustApprovedGate(vars.gateKey);
        if (approvedSealTimerRef.current !== null) {
          window.clearTimeout(approvedSealTimerRef.current);
        }
        approvedSealTimerRef.current = window.setTimeout(() => {
          setJustApprovedGate(null);
          approvedSealTimerRef.current = null;
        }, 1900);
      }
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "provenance", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const autonomyM = useMutation({
    mutationFn: (payload: {
      autonomy_mode: "supervised" | "delegated_gates" | "autopilot_to_submission";
      delegated_gates: string[];
    }) =>
      studioApi.put(`/projects/${slug}/autonomy`, {
        ...payload,
        actor: "human",
      }),
    onSuccess: (_d, vars) => {
      pushToast(`Autonomy policy updated to ${humanizeAutonomyMode(vars.autonomy_mode)} (HMAC-signed)`);
      setCustomDelegatedGates(null);
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const updateProjectSettingsM = useMutation({
    mutationFn: (payload: {
      rigor_mode?: string;
      current_phase?: string;
      domain_pack?: string;
      secondary_domain_packs?: string[];
    }) => studioApi.patch(`/projects/${slug}`, payload),
    onSuccess: (_data, vars) => {
      pushToast(
        vars.domain_pack
          ? `Switched project subject to ${vars.domain_pack}`
          : vars.secondary_domain_packs
            ? "Updated blended secondary subjects"
            : "Updated project lifecycle settings"
      );
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "checklists", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "journals"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const ackDriftM = useMutation({
    mutationFn: (payload: { entity_id: string; fingerprint?: string }) =>
      studioApi.post("/alerts/acknowledge", {
        alert_kind: "phase_drift",
        entity_id: payload.entity_id,
        fingerprint: payload.fingerprint,
      }),
    onSuccess: () => {
      pushToast("Phase/gate drift acknowledged");
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const restoreDriftM = useMutation({
    mutationFn: (entity_id: string) =>
      studioApi.del(`/alerts/acknowledge/phase_drift/${encodeURIComponent(entity_id)}`),
    onSuccess: () => {
      pushToast("Phase/gate drift alert restored");
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const decidePivotM = useMutation({
    mutationFn: ({ revisionId, decision, chosenOption }: { revisionId: string; decision: "approved" | "rejected"; chosenOption?: string }) =>
      studioApi.post(`/projects/${slug}/pivots/${revisionId}/decide`, {
        decision,
        chosen_option: chosenOption ?? "",
        actor: "human",
      }),
    onSuccess: (_, vars) => {
      pushToast(`Pivot ${vars.decision}`);
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const addTaskM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/tasks`, {
        title: taskTitle,
        description: taskDesc,
        owner: taskOwner,
        phase: taskPhase || detailQ.data?.project.current_phase || "init",
        category: taskCategory || "general",
      }),
    onSuccess: () => {
      setTaskTitle("");
      setTaskDesc("");
      void qc.invalidateQueries({ queryKey: ["studio", "tasks", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const toggleTaskM = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      studioApi.patch(`/tasks/${id}`, { status }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["studio", "tasks", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const deleteTaskM = useMutation({
    mutationFn: (id: string) => studioApi.del(`/tasks/${id}`),
    onSuccess: () => {
      pushToast("Removed task");
      void qc.invalidateQueries({ queryKey: ["studio", "tasks", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const pivotM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/pivots`, {
        title: pivotTitle,
        rationale: pivotRationale,
        impact_class: pivotImpact,
      }),
    onSuccess: () => {
      pushToast(`Logged ${pivotImpact} study pivot & preserved git history`);
      setPivotTitle("");
      setPivotRationale("");
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const revertM = useMutation({
    mutationFn: (sha: string) => studioApi.post(`/projects/${slug}/commits/${sha}/revert`),
    onSuccess: () => {
      pushToast("Reverted commit cleanly");
      void qc.invalidateQueries({ queryKey: ["studio", "project", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const toggleCommitPreview = async (sha: string) => {
    if (expandedCommitSha === sha) {
      setExpandedCommitSha(null);
      return;
    }
    setExpandedCommitSha(sha);
    if (commitDetails[sha] || !slug) return;
    setLoadingCommitSha(sha);
    try {
      const detail = await studioApi.get<CommitDetail>(`/projects/${slug}/commits/${sha}`);
      setCommitDetails((prev) => ({ ...prev, [sha]: detail }));
    } catch (e) {
      pushToast((e as Error).message, "destructive");
    } finally {
      setLoadingCommitSha(null);
    }
  };

  const allTasks = useMemo(() => tasksQ.data?.tasks ?? [], [tasksQ.data?.tasks]);
  const visibleTasks = useMemo(() => {
    const q = taskSearch.trim().toLowerCase();
    return allTasks.filter((t) => {
      if (hideDoneTasks && t.status === "done") return false;
      if (taskOwnerFilter === "my_turn" && (t.owner === "ai" || t.status === "done")) return false;
      if (taskOwnerFilter !== "all" && taskOwnerFilter !== "my_turn" && t.owner !== taskOwnerFilter) return false;
      if (taskStatusFilter !== "all" && t.status !== taskStatusFilter) return false;
      if (taskPhaseFilter !== "all" && t.phase !== taskPhaseFilter) return false;
      if (q && !t.title.toLowerCase().includes(q) && !(t.description ?? "").toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allTasks, taskOwnerFilter, taskStatusFilter, taskPhaseFilter, taskSearch, hideDoneTasks]);

  if (detailQ.isPending) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="space-y-2">
          <Skeleton className="h-7 w-96" />
          <Skeleton className="h-4 w-2/3" />
        </div>
        <Skeleton className="h-64 w-full rounded-lg" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Skeleton className="h-52 w-full rounded-lg" />
          <Skeleton className="h-52 w-full rounded-lg" />
        </div>
      </div>
    );
  }

  if (detailQ.isError || !detailQ.data) {
    return (
      <Card className="border-destructive/40">
        <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
          <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
          <p className="text-sm font-medium">Unable to load pipeline & gates</p>
          <p className="text-xs text-muted-foreground">
            {detailQ.error instanceof Error
              ? detailQ.error.message
              : "Check the project slug or backend status."}
          </p>
          <Button variant="outline" size="sm" onClick={() => void detailQ.refetch()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const d = detailQ.data;
  const batches = d.batches ?? [];
  const snapshots = provenanceQ.data?.snapshots ?? [];
  const gateStatusByKey = new Map(d.gates.map((g) => [g.gate_key, g.status]));
  const activeStageIdx = Math.max(
    0,
    LIFECYCLE_STAGES.findIndex((s) =>
      (s.phases as readonly string[]).includes(d.project.current_phase)
    )
  );
  const phaseDrift = d.phase_drift ?? d.project.phase_drift ?? null;
  const detectedStageIdx = phaseDrift?.out_of_sync
    ? Math.max(
        activeStageIdx,
        LIFECYCLE_STAGES.findIndex((s) =>
          (s.phases as readonly string[]).includes(phaseDrift.detected_stage)
        )
      )
    : activeStageIdx;

  return (
    <div className="space-y-6">
      {(tasksQ.isError || provenanceQ.isError || runsQ.isError || figuresQ.isError) && (
        <QueryErrorState
          compact
          title="Some pipeline details could not be loaded"
          error={tasksQ.error ?? provenanceQ.error ?? runsQ.error ?? figuresQ.error}
          onRetry={() => {
            if (tasksQ.isError) void tasksQ.refetch();
            if (provenanceQ.isError) void provenanceQ.refetch();
            if (runsQ.isError) void runsQ.refetch();
            if (figuresQ.isError) void figuresQ.refetch();
          }}
        />
      )}
      <div className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="text-lg font-semibold tracking-tight sm:text-2xl">
            <span className="sm:hidden">Pipeline &amp; Gates</span>
            <span className="hidden sm:inline">
              Pipeline, Gates &amp; Human-AI Plan — {d.project.name}
            </span>
          </h1>
          <p className="max-w-2xl text-xs text-muted-foreground sm:text-sm">
            HMAC-signed human approval gates, Human-vs-AI responsibility split, mid-study pivots, and revertible agent git history.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tag className="capitalize">
            Phase: {d.project.current_phase.replace(/_/g, " ")} ({d.project.workflow_status})
          </Tag>
          <AgentPromptButton
            prompt={agentPrompts.manageGates(slug ?? "")}
            label="Ask Agent to Check Gates"
            testId="ask-agent-manage-gates"
          />
        </div>
      </div>

      {/* Visual 9-Stage Research Lifecycle Stepper */}
      {openReqs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-fill/40 bg-warning-fill/10 px-4 py-2.5 text-xs text-warning">
          <div className="flex min-w-0 items-center gap-2">
            <Inbox className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <span className="truncate font-medium">
              {plural(openReqs.length, "Action Inbox request")} waiting on you:{" "}
              <strong>{openReqs[0].title}</strong>
            </span>
          </div>
          <Link
            to={`/inbox?id=${encodeURIComponent(openReqs[0].id)}`}
            className="shrink-0 font-semibold text-warning underline hover:opacity-80"
          >
            Open Action Inbox →
          </Link>
        </div>
      )}

      {phaseDrift?.out_of_sync && !phaseDrift.acknowledged && (
        <div
          role="status"
          data-testid="phase-drift-banner"
          className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-warning-fill/45 bg-warning-fill/10 px-4 py-3 text-xs text-warning"
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              <AlertCircle
                className="h-4 w-4 shrink-0 text-warning"
                aria-hidden="true"
              />
              <span>
                {phaseDrift.bypassed_gates.length > 0
                  ? `Workspace ahead of recorded phase — not signed off: ${phaseDrift.bypassed_gates.map((g) => humanizeGate(g, true)).join(", ")}`
                  : `Recorded phase '${phaseDrift.recorded_phase}' is behind detected activity '${phaseDrift.detected_stage}'`}
              </span>
            </div>
            <p className="leading-relaxed text-warning">
              <AutoLinkProjectFiles slug={slug} text={phaseDrift.summary} />
            </p>
            {phaseDrift.evidence.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {phaseDrift.evidence.map((ev) => (
                  <Tag key={ev} className="font-mono text-warning">
                    <AutoLinkProjectFiles slug={slug} text={ev} />
                  </Tag>
                ))}
              </div>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {phaseDrift.bypassed_gates.length === 0 ? (
              <Button
                type="button"
                size="sm"
                disabled={updateProjectSettingsM.isPending}
                onClick={() =>
                  updateProjectSettingsM.mutate({
                    current_phase: phaseDrift.detected_stage,
                  })
                }
              >
                {updateProjectSettingsM.isPending
                  ? "Syncing..."
                  : `Sync Phase to ${phaseDrift.detected_stage}`}
              </Button>
            ) : (
              <AgentPromptButton
                prompt={agentPrompts.syncProjectPhaseAndGates(
                  slug ?? "",
                  phaseDrift.summary
                )}
                label="Copy Sync & Gate Catch-Up Prompt"
                size="sm"
                variant="secondary"
                testId="copy-sync-gates-prompt"
              />
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="ack-phase-drift-btn"
              disabled={ackDriftM.isPending}
              onClick={() =>
                ackDriftM.mutate({
                  entity_id: d.project.id,
                  fingerprint: phaseDrift.fingerprint,
                })
              }
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Acknowledge
            </Button>
          </div>
        </div>
      )}

      {phaseDrift?.out_of_sync && phaseDrift.acknowledged && (
        <div
          data-testid="phase-drift-acknowledged-bar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground"
        >
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
            Phase/gate drift acknowledged (will re-alert if new gates are bypassed).
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs"
            disabled={restoreDriftM.isPending}
            onClick={() => restoreDriftM.mutate(d.project.id)}
          >
            Show Alert
          </Button>
        </div>
      )}

      <Card>
        <CardContent className="p-3 sm:p-4">
          <div className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div className="flex min-w-[740px] items-start justify-between gap-1">
              {LIFECYCLE_STAGES.map((stage, idx) => {
                const done = idx < activeStageIdx;
                const current = idx === activeStageIdx;
                const driftAhead =
                  Boolean(phaseDrift?.out_of_sync) &&
                  idx > activeStageIdx &&
                  idx <= detectedStageIdx;
                const gateStatus = stage.gateAfter
                  ? gateStatusByKey.get(stage.gateAfter) ?? "locked"
                  : null;
                const gateNum = stage.gateAfter
                  ? stage.gateAfter.split("_")[1]
                  : null;
                return (
                  <div key={stage.key} className="flex flex-1 items-center gap-1">
                    {stage.gateAfter ? (
                      <button
                        type="button"
                        onClick={() => {
                          const targetGate = stage.gateAfter;
                          if (targetGate) {
                            setToggledGates((prev) => ({ ...prev, [targetGate]: true }));
                            const el = document.getElementById(`gate-card-${targetGate}`);
                            if (el && typeof el.scrollIntoView === "function") {
                              el.scrollIntoView({ behavior: "smooth", block: "center" });
                            }
                          }
                        }}
                        title={
                          driftAhead
                            ? `${stage.label}: Artifacts detected on disk ahead of recorded phase`
                            : `${stage.label} — click to jump to ${humanizeGate(stage.gateAfter, true)}`
                        }
                        className="flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center rounded p-0.5 hover:bg-muted/50 transition-colors"
                      >
                        <div
                          className={cn(
                            "flex h-6 w-6 items-center justify-center rounded-full border text-xs font-semibold tabular-nums transition-colors",
                            done
                              ? "border-success-fill/60 bg-success-fill/15 text-success"
                              : current
                                ? "border-primary bg-primary text-primary-foreground"
                                : driftAhead
                                  ? "border-dashed border-warning-fill/70 bg-warning-fill/15 text-warning"
                                  : "border-border bg-muted/40 text-muted-foreground"
                          )}
                        >
                          {done ? "✓" : idx + 1}
                        </div>
                        <span
                          className={cn(
                            "truncate text-xs leading-tight",
                            current
                              ? "font-semibold text-foreground"
                              : done
                                ? "text-success"
                                : driftAhead
                                  ? "font-medium text-warning"
                                  : "text-muted-foreground"
                          )}
                        >
                          {stage.label}
                        </span>
                      </button>
                    ) : (
                      <div
                        title={
                          driftAhead
                            ? `${stage.label}: Artifacts detected on disk ahead of recorded phase`
                            : stage.label
                        }
                        className="flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center rounded p-0.5"
                      >
                        <div
                          className={cn(
                            "flex h-6 w-6 items-center justify-center rounded-full border text-xs font-semibold tabular-nums transition-colors",
                            done
                              ? "border-success-fill/60 bg-success-fill/15 text-success"
                              : current
                                ? "border-primary bg-primary text-primary-foreground"
                                : driftAhead
                                  ? "border-dashed border-warning-fill/70 bg-warning-fill/15 text-warning"
                                  : "border-border bg-muted/40 text-muted-foreground"
                          )}
                        >
                          {done ? "✓" : idx + 1}
                        </div>
                        <span
                          className={cn(
                            "truncate text-xs leading-tight",
                            current
                              ? "font-semibold text-foreground"
                              : done
                                ? "text-success"
                                : driftAhead
                                  ? "font-medium text-warning"
                                  : "text-muted-foreground"
                          )}
                        >
                          {stage.label}
                        </span>
                      </div>
                    )}
                    {stage.gateAfter && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetGate = stage.gateAfter;
                          if (!targetGate) return;
                          setToggledGates((prev) => ({ ...prev, [targetGate]: true }));
                          const el = document.getElementById(`gate-card-${targetGate}`);
                          if (el && typeof el.scrollIntoView === "function") {
                            el.scrollIntoView({ behavior: "smooth", block: "center" });
                          }
                        }}
                        title={`${humanizeGate(stage.gateAfter, true)}: ${humanizeGateStatus(gateStatus ?? "locked")} — click to inspect`}
                        className={cn(
                          "mb-4 flex shrink-0 items-center rounded border px-1 py-0.5 font-mono text-xs font-semibold transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          gateStatus === "approved" || gateStatus === "delegated_approved"
                            ? "border-success-fill/40 bg-success-fill/10 text-success"
                            : gateStatus === "waived"
                              ? "border-info-fill/40 bg-info-fill/10 text-info"
                              : gateStatus === "revision_requested"
                                ? "border-hue-orange/40 bg-hue-orange/10 text-hue-orange"
                                : gateStatus === "rejected"
                                  ? "border-danger-fill/40 bg-danger-fill/10 text-danger"
                                  : gateStatus === "pending"
                                    ? "border-warning-fill/40 bg-warning-fill/10 text-warning"
                                    : "border-border bg-muted/40 text-muted-foreground"
                        )}
                      >
                        G{gateNum}
                      </button>
                    )}
                    {!stage.gateAfter && idx < LIFECYCLE_STAGES.length - 1 && (
                      <div
                        className={cn(
                          "mb-4 h-px w-3 shrink-0",
                          done ? "bg-success-fill/50" : "bg-border"
                        )}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Approval Gates */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <CardTitle className="text-base">Approval Gates (HMAC-Signed)</CardTitle>
            <InfoTooltip
              title="HMAC-Signed Approval Gates 1–5"
              content="Gates 1–5 enforce human sign-off before advancing phases (direction, pilot, analysis lock, draft, submission). Each decision writes an HMAC-signed attestation and git snapshot. Agents can request review via MCP but can never approve a gate."
            />
          </div>
          <AgentPromptButton
            prompt={agentPrompts.manageGates(slug ?? "")}
            label="Prepare Gate Packet"
            size="xs"
            variant="secondary"
          />
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/20 text-xs">
            <button
              type="button"
              aria-expanded={showProjectSettings}
              data-testid="toggle-pipeline-settings"
              onClick={() => setShowProjectSettings((v) => !v)}
              className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/40"
            >
              <div className="flex flex-wrap items-center gap-2">
                {showProjectSettings ? (
                  <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                )}
                <span className="font-medium text-foreground">Project Settings &amp; Autonomy</span>
                <Tag>
                  {availableDomainPacks.find((dp) => dp.id === (d.project.domain_pack ?? "biomedical-engineering"))?.short_label ??
                    d.project.domain_pack ??
                    "Biomedical"}
                </Tag>
                <Tag className="capitalize">
                  {((d.project as { rigor_mode?: string }).rigor_mode ?? "standard").replace(/_/g, " ")}
                </Tag>
                <Tag>
                  {humanizeAutonomyMode(d.project.autonomy_mode)}
                </Tag>
              </div>
              <span className="text-xs font-medium text-primary">
                {showProjectSettings ? "Hide settings" : "Configure"}
              </span>
            </button>
            {showProjectSettings && (
              <div className="space-y-3 border-t border-border p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5 font-medium text-muted-foreground">
                    Subject:
                    <select
                      aria-label="Project subject domain pack"
                      data-testid="pipeline-domain-pack-select"
                      value={d.project.domain_pack ?? "biomedical-engineering"}
                      onChange={(e) => updateProjectSettingsM.mutate({ domain_pack: e.target.value })}
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    >
                      <optgroup label="Active Fields">
                        {availableDomainPacks
                          .filter((dp) => dp.id === "general" || dp.enabled !== false)
                          .map((dp) => (
                            <option key={dp.id} value={dp.id}>
                              {dp.label}
                            </option>
                          ))}
                      </optgroup>
                      {availableDomainPacks.some((dp) => dp.id !== "general" && dp.enabled === false) && (
                        <optgroup label="Other Installed Fields">
                          {availableDomainPacks
                            .filter((dp) => dp.id !== "general" && dp.enabled === false)
                            .map((dp) => (
                              <option key={dp.id} value={dp.id}>
                                {dp.label}
                              </option>
                            ))}
                        </optgroup>
                      )}
                      {d.project.domain_pack &&
                        !availableDomainPacks.some((dp) => dp.id === d.project.domain_pack) && (
                          <option value={d.project.domain_pack}>{d.project.domain_pack}</option>
                        )}
                    </select>
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-muted-foreground">Also blend:</span>
                    {availableDomainPacks
                      .filter((dp) => {
                        if (dp.id === "general") return false;
                        if (dp.id === (d.project.domain_pack ?? "biomedical-engineering")) return false;
                        const currentSec = d.project.secondary_domain_packs ?? [];
                        return dp.enabled !== false || currentSec.includes(dp.id);
                      })
                      .map((dp) => {
                        const currentSec = d.project.secondary_domain_packs ?? [];
                        const isOn = currentSec.includes(dp.id);
                        const nextSec = isOn
                          ? currentSec.filter((id) => id !== dp.id)
                          : [...currentSec, dp.id];
                        return (
                          <button
                            key={dp.id}
                            type="button"
                            data-testid={`pipeline-secondary-pack-${dp.id}`}
                            aria-pressed={isOn}
                            disabled={updateProjectSettingsM.isPending}
                            onClick={() =>
                              updateProjectSettingsM.mutate({ secondary_domain_packs: nextSec })
                            }
                            className={cn(
                              "rounded-full border px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                              isOn
                                ? "border-primary bg-primary/15 text-primary"
                                : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                            )}
                          >
                            {isOn ? "✓ " : "+ "}
                            {dp.short_label || dp.label}
                          </button>
                        );
                      })}
                  </div>
                  <label className="flex items-center gap-1.5 font-medium text-muted-foreground">
                    Rigor Mode:
                    <select
                      aria-label="Project rigor mode"
                      value={(d.project as { rigor_mode?: string }).rigor_mode ?? "standard"}
                      onChange={(e) => updateProjectSettingsM.mutate({ rigor_mode: e.target.value })}
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    >
                      <option value="exploratory">Exploratory (G3 &amp; G5 required)</option>
                      <option value="standard">Standard (EDA &amp; Draft unlocked)</option>
                      <option value="preregistered_clinical">Preregistered Clinical (Strict G1–G5)</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 font-medium text-muted-foreground">
                    Jump Phase:
                    <select
                      aria-label="Project current phase"
                      value={d.project.current_phase}
                      onChange={(e) => updateProjectSettingsM.mutate({ current_phase: e.target.value })}
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    >
                      {[
                        "init",
                        "lit_review",
                        "gap_hypothesis",
                        "study_and_protocol_design",
                        "data_discovery",
                        "live_data_collection",
                        "full_analysis",
                        "journal_match",
                        "drafting",
                        "peer_review",
                        "submission_bundle",
                      ].map((ph) => (
                        <option key={ph} value={ph}>
                          {humanizeStage(ph)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {/* Human-Authorized Gate Autonomy Policy Card */}
                <div className="rounded-lg border border-primary/30 bg-primary/[0.03] p-3.5 text-xs space-y-2.5" data-testid="autonomy-policy-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                      <span className="font-semibold text-foreground">Gate Autonomy Policy</span>
                      <Tag>
                        {humanizeAutonomyMode(d.project.autonomy_mode)}
                      </Tag>
                    </div>
                    {d.project.autonomy_mode && d.project.autonomy_mode !== "supervised" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        disabled={autonomyM.isPending}
                        onClick={() =>
                          autonomyM.mutate({ autonomy_mode: "supervised", delegated_gates: [] })
                        }
                      >
                        Revoke to Supervised
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={(d.project.autonomy_mode ?? "supervised") === "supervised" ? "default" : "outline"}
                      className="h-7 text-xs"
                      disabled={autonomyM.isPending}
                      onClick={() => autonomyM.mutate({ autonomy_mode: "supervised", delegated_gates: [] })}
                    >
                      Supervised (Default)
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={d.project.autonomy_mode === "autopilot_to_submission" ? "default" : "outline"}
                      className="h-7 text-xs"
                      disabled={autonomyM.isPending}
                      onClick={() =>
                        autonomyM.mutate({
                          autonomy_mode: "autopilot_to_submission",
                          delegated_gates: ["gate_1_direction", "gate_2_data_prereg", "gate_3_analysis_lock", "gate_4_journal"],
                        })
                      }
                    >
                      Autopilot to Gate 5 (G1–G4)
                    </Button>
                    <div className="flex flex-wrap items-center gap-1.5 border-l border-border pl-2">
                      {(["gate_1_direction", "gate_2_data_prereg", "gate_3_analysis_lock", "gate_4_journal"] as const).map((gk) => {
                        const activeList = customDelegatedGates ?? d.project.delegated_gates ?? [];
                        const checked = activeList.includes(gk);
                        return (
                          <label key={gk} className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = checked
                                  ? activeList.filter((x) => x !== gk)
                                  : [...activeList, gk];
                                setCustomDelegatedGates(next);
                              }}
                              className="accent-primary"
                            />
                            <span>{humanizeGate(gk, true)}</span>
                          </label>
                        );
                      })}
                      {customDelegatedGates !== null && (
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 text-xs"
                          disabled={autonomyM.isPending}
                          onClick={() =>
                            autonomyM.mutate({
                              autonomy_mode: customDelegatedGates.length > 0 ? "delegated_gates" : "supervised",
                              delegated_gates: customDelegatedGates,
                            })
                          }
                        >
                          Save Custom
                        </Button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Delegated gates are recorded sequentially as <span className="font-mono">delegated_approved</span> with provenance snapshots once required artifacts exist. Non-delegable rails: <strong>Gate 5</strong>, PHI egress, retracted citations, locked preregistration, and human-owned tasks.
                  </p>
                </div>
                <label className="flex items-center gap-1.5 text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={advanceOnApprove}
                    onChange={(e) => setAdvanceOnApprove(e.target.checked)}
                    className="rounded border-input"
                  />
                  Auto-advance phase on Approve/Waive
                </label>
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            {(() => {
              const firstActionableGateKey =
                d.gates.find((gt) => gt.status === "pending" || gt.status === "revision_requested")
                  ?.gate_key ?? null;
              return d.gates.map((g) => {
                const defaultExpanded = focusedGateParam
                  ? focusedGateParam === g.gate_key
                  : firstActionableGateKey === g.gate_key;
                const isExpanded =
                  toggledGates[g.gate_key] !== undefined
                    ? toggledGates[g.gate_key]
                    : defaultExpanded;
              const hasBrief = Boolean(g.brief_path) || Boolean(briefByGate[g.gate_key]);
              const isSettled =
                g.status === "approved" ||
                g.status === "waived" ||
                g.status === "delegated_approved";
              const isLocked = g.status === "locked";
              const isOverrideOpen = Boolean(overrideOpenGates[g.gate_key]);
              const isChanging = Boolean(changingDecisionGates[g.gate_key]);
              const isFocused = focusedGateParam === g.gate_key;
              return (
                <div
                  key={g.gate_key}
                  id={`gate-card-${g.gate_key}`}
                  className={cn(
                    "rounded-lg border bg-background p-4 transition-colors",
                    isFocused ? "border-primary ring-2 ring-primary/25" : "border-border"
                  )}
                >
                  {justApprovedGate === g.gate_key && (
                    <GateSignOffSeal
                      gateLabel={humanizeGate(g.gate_key)}
                      className="mb-3"
                    />
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">{humanizeGate(g.gate_key)}</span>
                        <Status tone={GATE_STATUS_TONE[g.status] ?? "neutral"}>
                          {humanizeGateStatus(g.status)}
                        </Status>
                        {hasBrief && (
                          <Tag>
                            Brief Attached
                          </Tag>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Unlocks:{" "}
                        <span className="font-medium text-foreground">
                          {humanizeStage(g.unlocks_stage)}
                        </span>
                        {g.summary ? (
                          <>
                            {" · "}
                            <AutoLinkProjectFiles slug={slug} text={g.summary} />
                          </>
                        ) : (
                          ""
                        )}
                      </p>
                      {((g.required_artifacts?.length ?? 0) > 0 || (g.missing_checks?.length ?? 0) > 0) && (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs">
                          {(g.required_artifacts ?? []).map((art) => (
                            <ProjectFileLink
                              key={art}
                              slug={slug}
                              path={art}
                              showMissingState
                            />
                          ))}
                          {(g.missing_checks?.length ?? 0) > 0 && (
                            <Status tone="warning">
                              {plural(g.missing_checks!.length, "missing check")}
                            </Status>
                          )}
                        </div>
                      )}
                      {isSettled && (g.decided_by || g.reviewer_note || g.attestation_id) && (
                        <div className="space-y-0.5 text-xs">
                          {g.decided_by && (
                            <p className="text-muted-foreground">
                              Decided by: <span className="font-medium text-foreground">{g.decided_by}</span>
                            </p>
                          )}
                          {g.reviewer_note && (
                            <p className="text-muted-foreground">
                              Note:{" "}
                              <span className="text-foreground">
                                <AutoLinkProjectFiles slug={slug} text={g.reviewer_note} />
                              </span>
                            </p>
                          )}
                          {g.attestation_id && (
                            <p className={cn(
                              "font-mono",
                              g.status === "waived"
                                ? "text-info"
                                : "text-success"
                            )}>
                              Signed attestation: {g.attestation_id.slice(0, 12)}…
                            </p>
                          )}
                        </div>
                      )}
                      {!isSettled && g.attestation_id && (
                        <p className="font-mono text-xs text-muted-foreground">
                          Attestation: {g.attestation_id.slice(0, 12)}…
                        </p>
                      )}
                      {(!isSettled || isChanging) && (
                        <Input
                          className="mt-2 h-8 max-w-md text-xs"
                          placeholder={
                            isSettled
                              ? `Reason to revise/reject ${g.gate_key}...`
                              : `Note / waiver rationale for ${g.gate_key}...`
                          }
                          value={gateNotes[g.gate_key] ?? ""}
                          onChange={(e) => setGateNotes((prev) => ({ ...prev, [g.gate_key]: e.target.value }))}
                        />
                      )}
                    </div>

                    <div
                      className={cn(
                        "flex flex-wrap items-center gap-1.5",
                        isExpanded &&
                          "sm:sticky sm:bottom-0 sm:z-20 -mx-3.5 mt-1 rounded-b-lg border-t border-border bg-card/95 px-3.5 py-2 backdrop-blur-xs"
                      )}
                    >
                      <Button
                        size="sm"
                        variant={isExpanded ? "secondary" : "outline"}
                        onClick={() =>
                          setToggledGates((prev) => ({
                            ...prev,
                            [g.gate_key]: !isExpanded,
                          }))
                        }
                        data-testid={`toggle-packet-${g.gate_key}`}
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Review Packet
                      </Button>
                      <AgentPromptButton
                        prompt={agentPrompts.manageGates(slug ?? "", g.gate_key)}
                        label="Inspect"
                        size="xs"
                        variant="ghost"
                      />
                      {isSettled ? (
                        <>
                          {!isChanging ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-xs text-muted-foreground hover:text-foreground"
                              onClick={() =>
                                setChangingDecisionGates((prev) => ({ ...prev, [g.gate_key]: true }))
                              }
                            >
                              Change decision
                            </Button>
                          ) : (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={decideM.isPending}
                                onClick={() =>
                                  decideM.mutate({ gateKey: g.gate_key, decision: "revision_requested" })
                                }
                              >
                                Revise
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Reject ${g.title}`}
                                title={`Reject ${g.title}`}
                                className="text-danger hover:bg-danger-fill/10 hover:text-danger"
                                disabled={decideM.isPending}
                                onClick={() => decideM.mutate({ gateKey: g.gate_key, decision: "rejected" })}
                              >
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                Reject
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="text-xs text-muted-foreground"
                                onClick={() =>
                                  setChangingDecisionGates((prev) => ({ ...prev, [g.gate_key]: false }))
                                }
                              >
                                Cancel
                              </Button>
                            </>
                          )}
                        </>
                      ) : isLocked && !isOverrideOpen ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-xs text-muted-foreground hover:text-foreground"
                          onClick={() =>
                            setOverrideOpenGates((prev) => ({ ...prev, [g.gate_key]: true }))
                          }
                        >
                          Manual Override…
                        </Button>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            disabled={decideM.isPending}
                            onClick={() => decideM.mutate({ gateKey: g.gate_key, decision: "approved" })}
                            data-testid={`approve-${g.gate_key}`}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={decideM.isPending}
                            onClick={() => decideM.mutate({ gateKey: g.gate_key, decision: "waived" })}
                            data-testid={`waive-${g.gate_key}`}
                          >
                            Waive
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={decideM.isPending}
                            onClick={() =>
                              decideM.mutate({ gateKey: g.gate_key, decision: "revision_requested" })
                            }
                          >
                            Revise
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Reject ${g.title}`}
                            title={`Reject ${g.title}`}
                            className="text-danger hover:bg-danger-fill/10 hover:text-danger"
                            disabled={decideM.isPending}
                            onClick={() => decideM.mutate({ gateKey: g.gate_key, decision: "rejected" })}
                          >
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            Reject
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {isExpanded && slug && (
                    <GateReviewPacket
                      key={`${slug}-${g.gate_key}`}
                      slug={slug}
                      gateKey={g.gate_key}
                      gateTitle={g.title}
                      onBriefDetected={(found) =>
                        setBriefByGate((prev) =>
                          prev[g.gate_key] === found ? prev : { ...prev, [g.gate_key]: found }
                        )
                      }
                    />
                  )}
                </div>
              );
              });
            })()}
          </div>
        </CardContent>
      </Card>

      {/* Tasks & Study Pivots */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-4">
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">Human-vs-AI Responsibility Matrix</CardTitle>
              <InfoTooltip
                title="Human-vs-AI Responsibility Boundary"
                content="Separates physical or accountable tasks (data collection, wet-lab, IRB, ethics, HMAC gate sign-off) owned by humans from computational work (preprocessing, modeling, drafting, deterministic audits) delegated to AI agents."
              />
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs"
                onClick={() => setShowAddTaskForm((v) => !v)}
              >
                {showAddTaskForm ? "Cancel" : "+ Add Task"}
              </Button>
              <AgentPromptButton
                prompt={agentPrompts.manageTasks(slug ?? "")}
                label="Ask Agent to Plan Tasks"
                size="xs"
                testId="ask-agent-manage-tasks"
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {showAddTaskForm && (
              <form
                className="flex flex-wrap gap-2 rounded-lg border border-border bg-muted/20 p-2.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (taskTitle.trim()) {
                    addTaskM.mutate();
                    setShowAddTaskForm(false);
                  }
                }}
              >
              <Input
                className="min-w-[180px] flex-1"
                placeholder="e.g., Collect 20 EEG sessions"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
              />
              <select
                value={taskOwner}
                aria-label="Task owner"
                onChange={(e) => setTaskOwner(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="human">human</option>
                <option value="ai">ai</option>
                <option value="joint">joint</option>
              </select>
              <select
                value={taskPhase || d.project.current_phase}
                aria-label="Task phase"
                onChange={(e) => setTaskPhase(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {["init", "lit_review", "gap_hypothesis", "study_and_protocol_design", "data_discovery", "live_data_collection", "full_analysis", "journal_match", "drafting", "peer_review", "submission_bundle"].map((ph) => (
                  <option key={ph} value={ph}>{humanizeStage(ph)}</option>
                ))}
              </select>
              <select
                value={taskCategory}
                aria-label="Task category"
                onChange={(e) => setTaskCategory(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="general">general</option>
                <option value="data">data</option>
                <option value="software">software</option>
                <option value="hardware">hardware</option>
                <option value="ethics">ethics</option>
                <option value="writing">writing</option>
                <option value="review">review</option>
              </select>
              <Button size="sm" type="submit" disabled={!taskTitle.trim() || addTaskM.isPending}>
                Add
              </Button>
              </form>
            )}

            {allTasks.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter tasks by owner">
                  {(["all", "my_turn", "human", "ai", "joint"] as const).map((owner) => {
                    const count =
                      owner === "all"
                        ? allTasks.length
                        : owner === "my_turn"
                          ? allTasks.filter((t) => t.owner !== "ai" && t.status !== "done").length
                          : allTasks.filter((t) => t.owner === owner).length;
                    const active = taskOwnerFilter === owner;
                    return (
                      <button
                        key={owner}
                        type="button"
                        onClick={() => setTaskOwnerFilter(owner)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors tabular-nums",
                          active
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                        )}
                      >
                        <span>{owner === "my_turn" ? "My Turn" : owner}</span>
                        <span>{count}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Input
                    value={taskSearch}
                    onChange={(e) => setTaskSearch(e.target.value)}
                    placeholder="Filter tasks..."
                    className="h-7 min-w-[140px] flex-1 text-xs"
                  />
                  <select
                    aria-label="Filter tasks by status"
                    value={taskStatusFilter}
                    onChange={(e) => setTaskStatusFilter(e.target.value)}
                    className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="all">All statuses</option>
                    <option value="pending">Pending</option>
                    <option value="in_progress">In Progress</option>
                    <option value="blocked">Blocked</option>
                    <option value="done">Done</option>
                  </select>
                  <select
                    aria-label="Filter tasks by phase"
                    value={taskPhaseFilter}
                    onChange={(e) => setTaskPhaseFilter(e.target.value)}
                    className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="all">All phases</option>
                    {["init", "lit_review", "gap_hypothesis", "study_and_protocol_design", "data_discovery", "live_data_collection", "full_analysis", "journal_match", "drafting", "peer_review", "submission_bundle"].map((ph) => (
                      <option key={ph} value={ph}>{humanizeStage(ph)}</option>
                    ))}
                  </select>
                  <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={hideDoneTasks}
                      onChange={(e) => setHideDoneTasks(e.target.checked)}
                      className="accent-primary"
                    />
                    <span>Hide done</span>
                  </label>
                </div>
              </div>
            )}

            {visibleTasks.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                {allTasks.length === 0
                  ? "No tasks tracked yet. Add a human, AI, or joint task above."
                  : "No tasks match your current filters."}
              </p>
            ) : (
              <div className="space-y-2">
                {visibleTasks.map((t) => {
                  const isExp = Boolean(expandedTaskIds[t.id]);
                  const hasDetails = Boolean(t.description) || (t.checklist && t.checklist.length > 0);
                  return (
                    <div
                      key={t.id}
                      className={cn(
                        "rounded-md border bg-background px-3 py-2 text-xs transition-colors",
                        t.status === "blocked" ? "border-danger-fill/40 bg-danger-fill/5" : "border-border hover:bg-muted/30"
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setExpandedTaskIds((prev) => ({ ...prev, [t.id]: !isExp }))}
                            className="min-w-0 flex-1 text-left"
                          >
                            <span
                              className={cn(
                                "font-medium",
                                t.status === "done" ? "text-muted-foreground line-through" : "text-foreground"
                              )}
                            >
                              {t.title}
                            </span>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs">
                              <Tag className="capitalize">
                                {t.owner}
                              </Tag>
                              <Tag>
                                {humanizeStage(t.phase)}
                              </Tag>
                              {t.category && (
                                <Tag>
                                  {t.category}
                                </Tag>
                              )}
                            </div>
                          </button>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <select
                            aria-label={`Status for ${t.title}`}
                            value={t.status}
                            disabled={toggleTaskM.isPending && toggleTaskM.variables?.id === t.id}
                            onChange={(e) => toggleTaskM.mutate({ id: t.id, status: e.target.value })}
                            className={cn(
                              "h-7 rounded-md border px-2 text-xs font-medium",
                              t.status === "blocked"
                                ? "border-danger-fill/50 bg-danger-fill/10 text-danger"
                                : t.status === "in_progress"
                                  ? "border-primary/40 bg-primary/10 text-primary"
                                  : t.status === "done"
                                    ? "border-success-fill/40 bg-success-fill/10 text-success"
                                    : "border-input bg-background text-foreground"
                            )}
                          >
                            <option value="pending">Pending</option>
                            <option value="in_progress">In Progress</option>
                            <option value="blocked">Blocked</option>
                            <option value="done">Done</option>
                          </select>
                          {t.status !== "done" && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 gap-1 px-2 text-xs"
                              aria-label={`Mark "${t.title}" done`}
                              disabled={toggleTaskM.isPending && toggleTaskM.variables?.id === t.id}
                              onClick={() => toggleTaskM.mutate({ id: t.id, status: "done" })}
                            >
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              Done
                            </Button>
                          )}
                          <button
                            type="button"
                            aria-label={`Delete task ${t.title}`}
                            title="Delete task"
                            disabled={deleteTaskM.isPending}
                            onClick={async () => {
                              const ok = await askToConfirm({
                                title: "Delete task?",
                                body: `Remove "${t.title}" from the plan?`,
                                confirmLabel: "Delete",
                                danger: true,
                              });
                              if (ok) deleteTaskM.mutate(t.id);
                            }}
                            className="rounded p-1 text-muted-foreground transition-colors hover:bg-danger-fill/10 hover:text-danger"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      {isExp && hasDetails && (
                        <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2 text-xs text-muted-foreground">
                          {t.description && (
                            <p className="whitespace-pre-line">
                              <AutoLinkProjectFiles slug={slug} text={t.description} />
                            </p>
                          )}
                          {(t.checklist ?? []).map((item, idx) => (
                            <div key={idx} className="flex items-center gap-1.5">
                              <span>{item.done ? "☑" : "☐"}</span>
                              <span className={item.done ? "line-through" : ""}>
                                <AutoLinkProjectFiles slug={slug} text={item.text || item.label} />
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-4">
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">Mid-Study Pivot / Protocol Deviation</CardTitle>
              <InfoTooltip
                title="Documented Study Pivots"
                content="Canonical impact classes: Class A (Major hypothesis/endpoint/cohort redesign — reopens G1+G2 on approval), Class B (Methodological — reopens G2 on approval), Class C (Minor wording/metadata — reopens 0 gates). Proposals never lock gates until explicitly approved."
              />
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs"
                onClick={() => setShowLogPivotForm((v) => !v)}
              >
                {showLogPivotForm ? "Cancel" : "+ Log Pivot"}
              </Button>
              <AgentPromptButton
                prompt={agentPrompts.proposePivot(slug ?? "")}
                label="Draft Pivot via Agent"
                size="xs"
                testId="ask-agent-propose-pivot"
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {showLogPivotForm && (
              <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-2.5">
                <div className="flex flex-wrap gap-2">
                  <Input
                    className="min-w-[180px] flex-1"
                    placeholder="Pivot title (e.g., Switch to external validation cohort)"
                    value={pivotTitle}
                    onChange={(e) => setPivotTitle(e.target.value)}
                  />
                  <select
                    aria-label="Pivot impact class"
                    value={pivotImpact}
                    onChange={(e) => setPivotImpact(e.target.value)}
                    className="h-9 rounded-md border border-input bg-background px-2.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="Class A">Class A — Major Hypothesis/Cohort (reopens G1+G2 on approval)</option>
                    <option value="Class B">Class B — Methodological (reopens G2 on approval)</option>
                    <option value="Class C">Class C — Minor Wording/Metadata (0 gates)</option>
                  </select>
                </div>
                <Input
                  placeholder="Rationale / constraint change"
                  value={pivotRationale}
                  onChange={(e) => setPivotRationale(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!pivotTitle.trim() || pivotM.isPending}
                  onClick={() => {
                    pivotM.mutate();
                    setShowLogPivotForm(false);
                  }}
                >
                  {pivotM.isPending ? "Logging..." : "Log Pivot"}
                </Button>
              </div>
            )}

            <div className="space-y-2 pt-1">
              {d.revisions.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  No protocol deviations or pivots recorded.
                </p>
              ) : (
                d.revisions.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-md border border-border bg-background p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">
                        <AutoLinkProjectFiles slug={slug} text={r.title} />
                      </span>
                      <Tag className="shrink-0">
                        {r.impact_class} · {r.status}
                      </Tag>
                    </div>
                    {r.rationale && (
                      <p className="mt-1 leading-relaxed text-muted-foreground">
                        <AutoLinkProjectFiles slug={slug} text={r.rationale} />
                      </p>
                    )}
                    {r.status === "proposed" && (
                      <div className="mt-2 space-y-2">
                        {Array.isArray(r.options) && r.options.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {r.options.map((opt, idx) => {
                              const label = opt.label || opt.name || `Option ${idx + 1}`;
                              const chosen = (pivotChoiceById[r.id] ?? (r.options?.[0]?.label || r.options?.[0]?.name || "")) === label;
                              return (
                                <button
                                  key={label}
                                  type="button"
                                  onClick={() => setPivotChoiceById((prev) => ({ ...prev, [r.id]: label }))}
                                  className={cn(
                                    "rounded border px-2 py-0.5 text-xs font-medium",
                                    chosen ? "border-primary bg-primary/10 text-primary" : "border-border bg-muted/40 text-muted-foreground"
                                  )}
                                >
                                  {label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        <div className="flex gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={decidePivotM.isPending}
                            onClick={() =>
                              decidePivotM.mutate({
                                revisionId: r.id,
                                decision: "approved",
                                chosenOption: pivotChoiceById[r.id] ?? (r.options?.[0]?.label || r.options?.[0]?.name || ""),
                              })
                            }
                          >
                            Approve Pivot
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={decidePivotM.isPending}
                            onClick={() => decidePivotM.mutate({ revisionId: r.id, decision: "rejected" })}
                          >
                            Reject
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Experiment Runs & Registered Figures (collapsible) */}
      {((runsQ.data?.runs?.length ?? 0) > 0 || (figuresQ.data?.figures?.length ?? 0) > 0) && (
        <Card>
          <button
            type="button"
            aria-expanded={showRunsAndFigures}
            onClick={() => setShowRunsAndFigures((v) => !v)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30"
          >
            <div className="flex flex-wrap items-center gap-2">
              {showRunsAndFigures ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              )}
              <span className="text-sm font-semibold text-foreground">
                Experiment Runs &amp; Registered Figures
              </span>
              <Tag className="tabular-nums">{plural(runsQ.data?.runs?.length ?? 0, "run")}</Tag>
              <Tag className="tabular-nums">{plural(figuresQ.data?.figures?.length ?? 0, "figure")}</Tag>
            </div>
            <span className="text-xs text-muted-foreground">
              {showRunsAndFigures ? "Collapse" : "Expand"}
            </span>
          </button>
          {showRunsAndFigures && (
            <CardContent className="grid grid-cols-1 gap-4 border-t border-border pt-4 md:grid-cols-2">
              <div className="space-y-2 text-xs">
                <div className="font-semibold text-foreground">
                  Experiment Analysis Runs ({runsQ.data?.runs?.length ?? 0})
                </div>
                {(runsQ.data?.runs ?? []).slice(0, 8).map((run) => (
                  <div key={run.id} className="rounded border border-border bg-background p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">{run.run_label}</span>
                      <span className="font-mono text-xs text-muted-foreground">{run.git_commit_sha?.slice(0, 8) || "no-git"}</span>
                    </div>
                    <Link
                      to={`/projects/${encodeURIComponent(slug ?? "")}/files?path=${encodeURIComponent(run.script_path)}`}
                      className="mt-0.5 block font-mono text-xs text-primary hover:underline"
                    >
                      {run.script_path}
                    </Link>
                    {run.metrics && Object.keys(run.metrics).length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {Object.entries(run.metrics).slice(0, 4).map(([k, v]) => (
                          <Tag key={k} className="font-mono">
                            {k}={String(v)}
                          </Tag>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="space-y-2 text-xs">
                <div className="font-semibold text-foreground">
                  Registered Figures ({figuresQ.data?.figures?.length ?? 0})
                </div>
                {(figuresQ.data?.figures ?? []).slice(0, 8).map((fig, idx) => (
                  <div key={fig.id ?? `${fig.rel_path}-${idx}`} className="rounded border border-border bg-background p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        to={`/projects/${encodeURIComponent(slug ?? "")}/files?path=${encodeURIComponent(fig.rel_path)}`}
                        className="font-semibold text-primary hover:underline"
                      >
                        {fig.figure_label || fig.rel_path}
                      </Link>
                      <span className="font-mono text-xs text-muted-foreground">{fig.sha256?.slice(0, 8)}</span>
                    </div>
                    {fig.caption && (
                      <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">
                        <AutoLinkProjectFiles slug={slug} text={fig.caption} />
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </CardContent>
          )}
        </Card>
      )}

      {/* Revertible Agent Git History (collapsible) */}
      <Card>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-1 items-center gap-2">
            <button
              type="button"
              aria-expanded={showGitHistory}
              onClick={() => setShowGitHistory((v) => !v)}
              className="flex items-center gap-2 text-left text-sm font-semibold text-foreground hover:text-primary"
            >
              {showGitHistory ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              )}
              <GitCommit className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Revertible Agent Git History</span>
            </button>
            <InfoTooltip
              title="Revertible Agent Commits"
              content="Every write made through Studio MCP is committed with its agent role and project phase tag. Click a commit to inspect changed files, or Revert to create a clean git revert without erasing audit history."
            />
          </div>
          <Tag className="tabular-nums">
            {plural(d.commits.length, "commit")}
          </Tag>
        </div>
        {showGitHistory && (
        <CardContent className="space-y-2 border-t border-border pt-4">
          {d.commits.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              No git commits recorded yet.
            </p>
          ) : (
            d.commits.map((c) => {
              const isExpanded = expandedCommitSha === c.sha;
              const detail = commitDetails[c.sha];
              return (
                <div
                  key={c.sha}
                  className="rounded-md border border-border bg-background text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => void toggleCommitPreview(c.sha)}
                      className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      )}
                      <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-primary">
                        {c.short_sha}
                      </code>
                      <span className="min-w-0 break-words font-medium text-foreground">{c.subject}</span>
                      <span className="text-muted-foreground">
                        ({c.agent_role} · {c.phase})
                      </span>
                    </button>

                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 shrink-0 px-2.5 text-xs"
                      disabled={revertM.isPending}
                      onClick={() => {
                        void askToConfirm({
                          title: `Revert ${c.short_sha}?`,
                          body: c.subject,
                          confirmLabel: "Revert",
                          danger: true,
                        }).then((confirmed) => {
                          if (confirmed) revertM.mutate(c.sha);
                        });
                      }}
                    >
                      <RotateCcw className="h-3 w-3" />
                      Revert
                    </Button>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-border/70 bg-muted/25 px-4 py-3">
                      {loadingCommitSha === c.sha ? (
                        <p className="text-xs text-muted-foreground">Loading commit stat...</p>
                      ) : detail ? (
                        <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-muted-foreground">
                          <AutoLinkProjectFiles slug={slug} text={detail.stat} />
                        </pre>
                      ) : (
                        <p className="text-xs text-muted-foreground">No diff stat available.</p>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
        )}
      </Card>

      {/* Provenance Snapshots & Data Collection Batch QC (collapsible) */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-expanded={showAuditTelemetry}
              onClick={() => setShowAuditTelemetry((v) => !v)}
              className="flex items-center gap-2 text-left text-sm font-semibold text-foreground hover:text-primary"
            >
              {showAuditTelemetry ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              )}
              <span>Audit Telemetry</span>
            </button>
            <InfoTooltip
              title="Provenance & Collection QC"
              content="Tamper-evident SHA-256 directory snapshots recorded on every gate approval, plus rolling quality-control records logged during live data collection."
            />
            <Tag className="tabular-nums">{snapshots.length} snapshots</Tag>
            <Tag className="tabular-nums">{batches.length} batches</Tag>
          </div>
          {showAuditTelemetry && (
          <div className="flex items-center gap-1.5" role="tablist" onKeyDown={moveAndSelect} aria-label="Audit telemetry sections">
            <button
              type="button"
              role="tab"
              aria-selected={telemetryTab === "provenance"}
              tabIndex={telemetryTab === "provenance" ? 0 : -1}
              onClick={() => setTelemetryTab("provenance")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors tabular-nums",
                telemetryTab === "provenance"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              Provenance ({snapshots.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={telemetryTab === "batches"}
              tabIndex={telemetryTab === "batches" ? 0 : -1}
              onClick={() => setTelemetryTab("batches")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors tabular-nums",
                telemetryTab === "batches"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <Database className="h-3.5 w-3.5" aria-hidden="true" />
              Batch QC ({batches.length})
            </button>
          </div>
          )}
        </div>
        {showAuditTelemetry && (
        <CardContent className="space-y-2 border-t border-border pt-4 text-xs">
          {telemetryTab === "provenance" ? (
            snapshots.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-center text-muted-foreground">
                No tamper-evident SHA-256 provenance snapshots yet. Approving a gate creates one automatically.
              </p>
            ) : (
              snapshots.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3.5 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag className="font-mono">
                        {s.trigger}
                      </Tag>
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                        {s.root_hash.slice(0, 16)}…
                      </code>
                    </div>
                    {s.note && (
                      <p className="text-xs text-muted-foreground">
                        <AutoLinkProjectFiles slug={slug} text={s.note} />
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                    <div>
                      {s.file_count} files · {s.dir_count} dirs
                    </div>
                    <div>{new Date(s.created_at).toLocaleString()}</div>
                  </div>
                </div>
              ))
            )
          ) : batches.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-muted-foreground">
              No live data-collection batch QC logs recorded yet.
            </p>
          ) : (
            batches.map((b) => (
              <div
                key={b.id}
                className="space-y-1.5 rounded-md border border-border bg-background px-3.5 py-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">{b.batch_label}</span>
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="text-xs text-muted-foreground">
                      {b.record_count} records
                    </span>
                    <Status
                      tone={
                        b.qc_status === "pass"
                          ? "success"
                          : b.qc_status === "fail"
                            ? "danger"
                            : "warning"
                      }
                      className="capitalize"
                    >
                      {b.qc_status}
                    </Status>
                  </div>
                </div>
                {b.anomalies.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-warning">
                    {b.anomalies.map((a, idx) => (
                      <li key={idx}>
                        <AutoLinkProjectFiles slug={slug} text={a} />
                      </li>
                    ))}
                  </ul>
                )}
                {b.advice_markdown && (
                  <p className="text-xs text-muted-foreground">
                    <AutoLinkProjectFiles slug={slug} text={b.advice_markdown} />
                  </p>
                )}
              </div>
            ))
          )}
        </CardContent>
        )}
      </Card>
    </div>
  );
}

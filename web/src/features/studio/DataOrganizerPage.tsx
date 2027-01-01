import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  File,
  Folder,
  FolderInput,
  FolderSearch,
  HardDriveUpload,
  Inbox,
  Link2,
  Maximize2,
  Search,
  Server,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { askForText, askToConfirm, askToDiscard } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { RemovableChip, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { plural } from "@/lib/labels";
import { moveAndSelect } from "@/lib/moveFocus";
import { useDialog } from "@/lib/useDialog";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { ProjectFileLink } from "./AutoLinkProjectFiles";
import {
  DATASET_PAGE_SIZE_OPTIONS,
  DATASET_SORT_OPTIONS,
  DATASET_TIER_FILTER_OPTIONS,
  filterAndSortDatasets,
  paginateDatasets,
  type DatasetSortKey,
} from "./data/dataHelpers";
import { DiscoverDatasetsModal } from "./data/DiscoverDatasetsModal";
import { LocalFsBrowserModal } from "./LocalFsBrowserModal";
import { formatRelativeTime } from "./projects/projectHelpers";
import {
  formatBytes,
  studioApi,
  TIER_STYLES,
  type DatasetItem,
  type ProjectSummary,
} from "./studioApi";

type PrivacyTier = "public" | "deidentified" | "restricted-phi";
type StorageMode = "link" | "copy";
type InspectorTab = "schema" | "phi" | "pilot" | "provenance";

interface SelectedLocalItem {
  path: string;
  name: string;
  is_dir: boolean;
}

interface PilotReport {
  file: string;
  sampled_rows: number;
  column_count: number;
  columns: string[];
  missing_pct: number;
  has_group_id: boolean;
  phi_findings: Array<{ kind: string; severity: string; column?: string; detail?: string }>;
  feasibility_score: number;
  recommendation: "go" | "caution" | "no-go" | string;
  warnings: string[];
}

const PRIVACY_TIERS: Array<{
  value: PrivacyTier;
  label: string;
  summary: string;
  tooltip: string;
}> = [
  {
    value: "public",
    label: "public",
    summary: "Cloud + local allowed",
    tooltip:
      "Open-access, published, or synthetic data. Both cloud and local AI harnesses may inspect metadata and approved sample rows.",
  },
  {
    value: "deidentified",
    label: "deidentified",
    summary: "Leak-scanned, safe for ZDR",
    tooltip:
      "De-identified research data scanned for direct identifiers. Safe for Zero Data Retention (ZDR) cloud endpoints and local models.",
  },
  {
    value: "restricted-phi",
    label: "restricted-phi",
    summary: "Hard MCP egress block",
    tooltip:
      "Protected health information or sensitive participant data. MCP strictly blocks external cloud egress; local or BAA-covered models only.",
  },
];

const INSPECTOR_TABS: ReadonlyArray<{ id: InspectorTab; label: string }> = [
  { id: "schema", label: "Schema" },
  { id: "phi", label: "PHI & Privacy" },
  { id: "pilot", label: "Pilot Check" },
  { id: "provenance", label: "Provenance & Links" },
];

export default function DataOrganizerPage() {
  const { slug } = useParams();
  const isProjectScoped = Boolean(slug);
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const currentSlugRef = useRef<string | undefined>(slug);
  currentSlugRef.current = slug;
  const pendingSelectIdRef = useRef<string | null>(null);

  const [tier, setTier] = useState<PrivacyTier>("deidentified");
  const [uploadTargetProject, setUploadTargetProject] = useState<string>("");
  const [dragOver, setDragOver] = useState(false);
  const [draggingDatasetId, setDraggingDatasetId] = useState<string | null>(null);
  const [dragOverProjectId, setDragOverProjectId] = useState<string | null>(null);

  // Workbench filter/sort/pagination state
  const [searchQuery, setSearchQuery] = useState("");
  const [tierFilter, setTierFilter] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [unreviewedPhiOnly, setUnreviewedPhiOnly] = useState(false);
  const [sortKey, setSortKey] = useState<DatasetSortKey>("updated_desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(10);

  // Master-detail Inspector state
  const [selectedDsId, setSelectedDsId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("schema");
  const [editingPhiHashes, setEditingPhiHashes] = useState<Record<string, boolean>>({});
  const [schemaFullscreen, setSchemaFullscreen] = useState(false);
  const [confirmUnregisterId, setConfirmUnregisterId] = useState<string | null>(null);
  const [pilotReports, setPilotReports] = useState<Record<string, PilotReport>>({});
  const [pilotingId, setPilotingId] = useState<string | null>(null);

  // Open dataset discovery modal
  const [discoverOpen, setDiscoverOpen] = useState(false);

  // Workstation local file/folder picker + unified storage choice modal
  const [fsModalOpen, setFsModalOpen] = useState(false);
  const [pendingLocal, setPendingLocal] = useState<SelectedLocalItem | null>(null);
  const [choiceName, setChoiceName] = useState("");
  const [choiceProject, setChoiceProject] = useState(slug ?? "");
  const [choiceTier, setChoiceTier] = useState<PrivacyTier>("deidentified");
  const [choiceMode, setChoiceMode] = useState<StorageMode>("link");

  // Reset scoped UI state when switching between global /data and /projects/:slug/data
  useEffect(() => {
    setChoiceProject(slug ?? "");
    setUploadTargetProject("");
    setSelectedDsId(null);
    pendingSelectIdRef.current = null;
    setSearchQuery("");
    setTierFilter("");
    setProjectFilter("");
    setUnreviewedPhiOnly(false);
    setPage(1);
    setConfirmUnregisterId(null);
    setEditingPhiHashes({});
    setSchemaFullscreen(false);
    setFsModalOpen(false);
    setPendingLocal(null);
    setDiscoverOpen(false);
  }, [slug]);

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
  });

  const datasetsQ = useQuery({
    queryKey: ["studio", "datasets", slug ?? "all"],
    queryFn: () =>
      studioApi.get<{ datasets: DatasetItem[] }>(
        slug ? `/datasets?project_id=${encodeURIComponent(slug)}` : "/datasets"
      ),
  });

  const openRequestsQ = useQuery({
    queryKey: ["studio", "human-requests", "open", slug ?? "all"],
    queryFn: () =>
      studioApi.get<{
        requests: Array<{ id: string; title: string; kind: string; priority: string }>;
      }>(`/human-requests?status=open${slug ? `&project_id=${encodeURIComponent(slug)}` : ""}`),
  });
  const openDatasetReqs = (openRequestsQ.data?.requests ?? []).filter(
    (r) => r.kind === "dataset_download" || r.kind === "file_upload"
  );

  const uploadM = useMutation({
    mutationFn: async (file: File) => {
      const originSlug = slug;
      const fd = new FormData();
      fd.append("file", file);
      fd.append("name", file.name);
      fd.append("privacy_tier", tier);
      const targetSlug = slug ?? (uploadTargetProject || "");
      if (targetSlug) fd.append("project_id", targetSlug);
      const res = await studioApi.post<{ dataset: DatasetItem }>("/datasets/upload", fd);
      return { res, originSlug };
    },
    onSuccess: ({ res, originSlug }) => {
      pushToast(`Uploaded ${res.dataset.name} (${res.dataset.privacy_tier})`);
      if (originSlug === currentSlugRef.current) {
        pendingSelectIdRef.current = res.dataset.id;
        setSelectedDsId(res.dataset.id);
      }
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const ingestLocalM = useMutation({
    mutationFn: async () => {
      if (!pendingLocal) throw new Error("No workstation item selected");
      const originSlug = slug;
      const modeUsed = choiceMode;
      const targetSlug = slug ?? (choiceProject || "");
      const res = await studioApi.post<{ dataset: DatasetItem }>("/datasets/ingest-local", {
        local_path: pendingLocal.path,
        name: choiceName.trim() || pendingLocal.name,
        project_id: targetSlug || null,
        privacy_tier: choiceTier,
        mode: choiceMode,
      });
      return { res, originSlug, modeUsed };
    },
    onSuccess: ({ res, originSlug, modeUsed }) => {
      const verb = modeUsed === "link" ? "Linked zero-copy" : "Imported managed copy";
      pushToast(`${verb}: ${res.dataset.name} (${res.dataset.privacy_tier})`);
      if (originSlug === currentSlugRef.current) {
        pendingSelectIdRef.current = res.dataset.id;
        setSelectedDsId(res.dataset.id);
        setPendingLocal(null);
        setChoiceName("");
      }
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const importDialogRef = useDialog({
    open: Boolean(pendingLocal),
    onClose: () => setPendingLocal(null),
    closeOnEscape: !ingestLocalM.isPending,
    confirmDiscard: askToDiscard,
  });

  const moveM = useMutation({
    mutationFn: ({
      datasetId,
      toProjectId,
      fromProjectId,
    }: {
      datasetId: string;
      toProjectId: string;
      fromProjectId?: string | null;
    }) =>
      studioApi.post(`/datasets/${datasetId}/move`, {
        from_project_id: fromProjectId !== undefined ? fromProjectId : (slug ?? null),
        to_project_id: toProjectId,
      }),
    onSuccess: (_, vars) => {
      pushToast(
        vars.fromProjectId
          ? "Reassigned dataset across projects (no duplication)"
          : "Shared dataset with project (no duplication)"
      );
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const pilotM = useMutation({
    mutationFn: async (datasetId: string) => {
      setPilotingId(datasetId);
      return studioApi.post<{ dataset_id: string; report: PilotReport }>(
        `/datasets/${datasetId}/pilot`
      );
    },
    onSuccess: (res) => {
      setPilotReports((prev) => ({ ...prev, [res.dataset_id]: res.report }));
      setInspectorTab("pilot");
      pushToast(
        `Pilot score: ${res.report.feasibility_score}/100 (${res.report.recommendation})`
      );
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setPilotingId(null),
  });

  const patchDsM = useMutation({
    mutationFn: ({
      datasetId,
      payload,
    }: {
      datasetId: string;
      payload: Record<string, unknown>;
    }) => studioApi.patch<{ dataset: DatasetItem }>(`/datasets/${datasetId}`, payload),
    onSuccess: (res) => {
      pushToast(`Updated ${res.dataset.name} (${res.dataset.privacy_tier})`);
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const unregisterM = useMutation({
    mutationFn: (datasetId: string) => studioApi.del(`/datasets/${datasetId}`),
    onSuccess: (_, removedId) => {
      pushToast("Unregistered dataset (external files preserved)");
      setConfirmUnregisterId(null);
      if (selectedDsId === removedId) setSelectedDsId(null);
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const decidePhiM = useMutation({
    mutationFn: ({
      datasetId,
      findingHash,
      decision,
      column,
      escalate,
    }: {
      datasetId: string;
      findingHash: string;
      decision: string;
      column?: string;
      escalate?: boolean;
    }) =>
      studioApi.post(`/datasets/${datasetId}/phi-findings/${findingHash}/decide`, {
        decision,
        column,
        escalate_dataset: Boolean(escalate),
        note:
          decision === "dismissed_fp"
            ? "Dismissed as false positive by researcher"
            : "Confirmed PHI by researcher",
      }),
    onSuccess: (_, vars) => {
      pushToast(
        vars.decision === "dismissed_fp"
          ? "Marked Not PHI (false positive)"
          : "Confirmed PHI — egress locked"
      );
      setEditingPhiHashes((prev) => ({ ...prev, [vars.findingHash]: false }));
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const rescanDsM = useMutation({
    mutationFn: (datasetId: string) => studioApi.post(`/datasets/${datasetId}/rescan`, {}),
    onSuccess: () => {
      pushToast("Re-scanned dataset for PHI/PII");
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const attachProjM = useMutation({
    mutationFn: ({ datasetId, projectId }: { datasetId: string; projectId: string }) =>
      studioApi.post(`/datasets/${datasetId}/projects`, { project_id: projectId, role: "primary" }),
    onSuccess: () => {
      pushToast("Attached dataset to project (shared, no duplicate copy)");
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const detachProjM = useMutation({
    mutationFn: ({ datasetId, projectId }: { datasetId: string; projectId: string }) =>
      studioApi.del(`/datasets/${datasetId}/projects/${projectId}`),
    onSuccess: () => {
      pushToast("Detached dataset from project");
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const projects = useMemo(() => projectsQ.data?.projects ?? [], [projectsQ.data?.projects]);
  const datasets = useMemo(() => datasetsQ.data?.datasets ?? [], [datasetsQ.data?.datasets]);
  const activeProj = useMemo(() => projects.find((p) => p.slug === slug), [projects, slug]);
  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects]
  );

  const unreviewedPhiTotal = useMemo(
    () => datasets.filter((d) => (d.unreviewed_high_phi_count ?? 0) > 0).length,
    [datasets]
  );

  const filteredDatasets = useMemo(
    () =>
      filterAndSortDatasets(datasets, {
        searchQuery,
        tierFilter,
        projectFilter: isProjectScoped ? "" : projectFilter,
        unreviewedPhiOnly,
        sortKey,
      }),
    [datasets, searchQuery, tierFilter, isProjectScoped, projectFilter, unreviewedPhiOnly, sortKey]
  );

  useEffect(() => {
    setPage(1);
  }, [searchQuery, tierFilter, projectFilter, unreviewedPhiOnly, sortKey, pageSize]);

  const { pageItems, totalPages, safePage, startIdx, endIdx } = useMemo(
    () => paginateDatasets(filteredDatasets, page, pageSize),
    [filteredDatasets, page, pageSize]
  );

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  // Keep a valid visible dataset selected in the Inspector, without clobbering newly uploaded items mid-refetch
  useEffect(() => {
    const pendingId = pendingSelectIdRef.current;
    if (pendingId) {
      if (filteredDatasets.some((d) => d.id === pendingId)) {
        pendingSelectIdRef.current = null;
        if (selectedDsId !== pendingId) setSelectedDsId(pendingId);
        return;
      }
      if (datasetsQ.isFetching) return;
      pendingSelectIdRef.current = null;
    }
    if (filteredDatasets.length === 0) {
      if (selectedDsId !== null) setSelectedDsId(null);
      return;
    }
    if (!selectedDsId || !pageItems.some((d) => d.id === selectedDsId)) {
      setSelectedDsId(pageItems[0]?.id ?? filteredDatasets[0].id);
      setConfirmUnregisterId(null);
    }
  }, [filteredDatasets, pageItems, selectedDsId, datasetsQ.isFetching]);

  const selectedDs = useMemo(
    () => (selectedDsId ? datasets.find((d) => d.id === selectedDsId) ?? null : null),
    [datasets, selectedDsId]
  );

  const handleFileDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    for (const f of files) uploadM.mutate(f);
  };

  const handleLocalSelect = (entry: SelectedLocalItem) => {
    setPendingLocal(entry);
    setChoiceName(entry.name);
    setChoiceProject(slug ?? uploadTargetProject);
    setChoiceTier(tier);
    setChoiceMode("link");
  };

  const renderSchemaTable = (ds: DatasetItem) =>
    ds.schema.columns && ds.schema.columns.length > 0 ? (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse tabular-nums">
          <thead>
            <tr className="border-b border-border bg-muted/40">
              {ds.schema.columns.map((c) => {
                const tag = ds.column_tags?.[c] ?? "safe";
                const nextTag = tag === "safe" ? "quasi-id" : tag === "quasi-id" ? "phi" : "safe";
                return (
                  <th
                    key={c}
                    className="whitespace-nowrap px-2.5 py-1.5 text-left font-medium text-foreground"
                  >
                    <div className="flex flex-col gap-0.5">
                      <span>{c}</span>
                      <button
                        type="button"
                        title="Click to cycle PHI tag (safe → quasi-id → phi)"
                        onClick={async () => {
                          if (tag === "phi" && nextTag !== "phi") {
                            const ok = await askToConfirm({
                              title: `Remove PHI protection from "${c}"?`,
                              body: `Column "${c}" will change from PHI to ${nextTag} and may be visible to cloud agents.`,
                              confirmLabel: "Change tag",
                              danger: true,
                            });
                            if (!ok) return;
                          }
                          patchDsM.mutate({
                            datasetId: ds.id,
                            payload: { column_tags: { [c]: nextTag } },
                          });
                        }}
                        className={cn(
                          "w-fit rounded border px-1 py-0 font-mono text-[10px] uppercase",
                          tag === "phi"
                            ? "border-danger-fill/40 bg-danger-fill/10 text-danger"
                            : tag === "quasi-id"
                              ? "border-warning-fill/40 bg-warning-fill/10 text-warning"
                              : "border-border bg-background text-muted-foreground"
                        )}
                      >
                        {tag}
                      </button>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {(ds.schema.sample_rows ?? []).map((r, i) => (
              <tr key={i} className="hover:bg-muted/30">
                {r.map((cell, j) => (
                  <td
                    key={j}
                    className="whitespace-nowrap px-2.5 py-1 font-mono text-xs text-muted-foreground"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : (
      <p className="py-4 text-xs text-muted-foreground">
        No tabular CSV preview available ({ds.schema.format || "binary"}).
      </p>
    );

  const firstProjSlugForSelected = selectedDs
    ? slug ??
      selectedDs.projects
        .map((lnk) => projectNameById.get(lnk.project_id)?.slug)
        .find(Boolean) ??
      "workspace"
    : "workspace";

  return (
    <div className="flex flex-col gap-3 lg:min-h-0 lg:flex-1">
      {/* Row 1: Compact Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-xl font-semibold tracking-tight">
            Data Organizer{" "}
            <span className="font-normal text-muted-foreground">
              {activeProj ? `— ${activeProj.name}` : isProjectScoped ? `— ${slug}` : "(All Projects)"}
            </span>
          </h1>
          <Tag className="tabular-nums">{datasets.length}</Tag>
          <InfoTooltip
            title="Zero-Copy & Privacy Governance"
            content={
              isProjectScoped
                ? "Project-scoped view: uploads and workstation links auto-attach directly to this project. Studio hashes datasets with SHA-256, scans column headers for PHI, and enforces privacy tiers at the MCP gateway."
                : "Global dataset catalog: upload to the shared registry or pick an optional target project. Drag dataset rows onto project chips to reassign without duplicating files on disk."
            }
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            data-testid="open-discover-modal-btn"
            onClick={() => setDiscoverOpen(true)}
          >
            <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            Discover Open Data
          </Button>
          <Link
            to="/servers?category=data"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
          >
            <Server className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            Data MCPs →
          </Link>
          <AgentPromptButton
            prompt={agentPrompts.addDataset(slug)}
            label="Ask Agent to Add Data"
            size="sm"
            testId="ask-agent-add-data"
          />
        </div>
      </div>

      {/* Row 2: Open agent dataset requests strip (conditional) */}
      {openDatasetReqs.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-fill/40 bg-warning-fill/10 px-3.5 py-2 text-xs text-warning">
          <div className="flex min-w-0 items-center gap-2">
            <Inbox className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
            <span className="truncate font-medium">
              {plural(openDatasetReqs.length, "agent data request")} waiting:{" "}
              <strong>{openDatasetReqs[0].title}</strong>
            </span>
          </div>
          <Link
            to={`/inbox?id=${encodeURIComponent(openDatasetReqs[0].id)}`}
            className="shrink-0 font-semibold text-warning underline hover:opacity-80"
          >
            Fulfill in Action Inbox →
          </Link>
        </div>
      )}

      {/* Row 3: Prominent Upload & Drop Zone */}
      <div
        onDragOver={(e) => {
          if (draggingDatasetId) return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          if (draggingDatasetId) return;
          handleFileDrop(e);
        }}
        data-testid="dataset-dropzone"
        className={cn(
          "shrink-0 rounded-xl border-2 border-dashed px-4 py-3.5 transition-colors",
          dragOver
            ? "border-primary bg-primary/10 ring-2 ring-primary/15"
            : "border-border bg-muted/20 hover:border-primary/45 hover:bg-primary/[0.02]"
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-[240px] flex-1 items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
              <Upload className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">
                {uploadM.isPending
                  ? "Uploading & scanning dataset..."
                  : "Drop datasets or documents here to upload"}
              </p>
              <p className="text-xs text-muted-foreground">
                CSV, TSV, ZIP, EDF, or media · Auto SHA-256 hash &amp; PHI header scan
              </p>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            data-testid="dataset-file-input"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              for (const f of files) uploadM.mutate(f);
              e.target.value = "";
            }}
          />

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              className="h-10 gap-2 px-4 text-sm font-medium shadow-xs"
              disabled={uploadM.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              <HardDriveUpload className="h-4 w-4" aria-hidden="true" />
              Upload from Device
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10 gap-2 px-4 text-sm font-medium"
              onClick={() => setFsModalOpen(true)}
              aria-label="Browse Workstation Files & Folders"
              data-testid="browse-workstation-btn"
            >
              <FolderSearch className="h-4 w-4" aria-hidden="true" />
              Browse Workstation
            </Button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
          <div
            role="radiogroup"
            onKeyDown={moveAndSelect}
            aria-label="Default upload privacy tier"
            className="flex flex-wrap items-center gap-1.5"
          >
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              Privacy tier:
              <InfoTooltip
                title="Privacy Tiers"
                content="public: cloud + local allowed · deidentified: leak-scanned, safe for ZDR · restricted-phi: hard MCP egress block."
              />
            </span>
            {PRIVACY_TIERS.map((t) => {
              const active = tier === t.value;
              return (
                <button
                  key={t.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  title={t.tooltip}
                  onClick={() => setTier(t.value)}
                  className={cn(
                    "inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? TIER_STYLES[t.value]
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {isProjectScoped ? (
            <span
              data-testid="scoped-project-badge"
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 text-xs font-medium text-primary"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              Auto-attach: {activeProj?.name ?? slug}
            </span>
          ) : (
            <select
              data-testid="global-upload-project-select"
              aria-label="Attach upload to project"
              value={uploadTargetProject}
              onChange={(e) => setUploadTargetProject(e.target.value)}
              className="h-8 max-w-[240px] rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="">Attach to: Shared catalog</option>
              {projects.map((p) => (
                <option key={p.id} value={p.slug}>
                  Attach to: {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Row 4: 7/5 Master-Detail Workbench */}
      <div className="grid grid-cols-1 gap-3 lg:min-h-0 lg:flex-1 lg:grid-cols-12">
        {/* Left Pane: Search/Sort/Filter + Scrollable Dataset Table + Pagination */}
        <section
          aria-label="Registered datasets"
          className="flex flex-col rounded-xl border border-border bg-card lg:col-span-7 lg:min-h-[360px] lg:overflow-hidden"
        >
          {/* Search / Filter / Sort Bar */}
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/20 p-2.5">
            <div className="relative min-w-[170px] flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                data-testid="datasets-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by name, column, path, or SHA-256..."
                aria-label="Filter datasets"
                className="h-8 pl-8 pr-7 text-xs"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear dataset search"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <select
              data-testid="datasets-tier-filter"
              aria-label="Filter datasets by privacy tier"
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value)}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {DATASET_TIER_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            {!isProjectScoped && (
              <select
                data-testid="datasets-project-filter"
                aria-label="Filter datasets by project"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="h-8 max-w-[170px] rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="">All projects</option>
                <option value="__unassigned__">Unassigned only</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}

            <select
              data-testid="datasets-sort-select"
              aria-label="Sort datasets"
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as DatasetSortKey)}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {DATASET_SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            {unreviewedPhiTotal > 0 && (
              <Button
                type="button"
                size="sm"
                data-testid="datasets-phi-filter"
                aria-pressed={unreviewedPhiOnly}
                variant={unreviewedPhiOnly ? "secondary" : "outline"}
                onClick={() => setUnreviewedPhiOnly((v) => !v)}
                className="h-8 gap-1 px-2 text-xs"
              >
                <ShieldAlert className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                <span className="tabular-nums">PHI ({unreviewedPhiTotal})</span>
              </Button>
            )}
          </div>

          {/* Global drag-to-project targets (appear cleanly ONLY when dragging on global /data) */}
          {!isProjectScoped && draggingDatasetId && projects.length > 0 && (
            <div
              data-testid="global-drop-targets"
              className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-primary/30 bg-primary/5 px-3 py-2 text-xs"
            >
              <span className="mr-1 font-medium text-primary">Drop onto project to share (no duplication):</span>
              {projects.map((p) => {
                const isDropActive = dragOverProjectId === p.id;
                return (
                  <div
                    key={p.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverProjectId(p.id);
                    }}
                    onDragLeave={() => setDragOverProjectId(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverProjectId(null);
                      const dsId = draggingDatasetId || e.dataTransfer.getData("text/plain");
                      if (dsId) moveM.mutate({ datasetId: dsId, toProjectId: p.id });
                      setDraggingDatasetId(null);
                    }}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium transition-colors",
                      isDropActive
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-primary/40 bg-background text-foreground"
                    )}
                  >
                    <FolderInput className="h-3 w-3" aria-hidden="true" />
                    <span>{p.name}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Scrollable Dataset Rows */}
          <div className="ors-scroll lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            {datasetsQ.isPending ? (
              <div className="space-y-2 p-3" aria-busy="true">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-14 w-full rounded-lg" />
                ))}
              </div>
            ) : datasetsQ.isError ? (
              <div className="flex flex-col items-center justify-center gap-2.5 p-10 text-center">
                <AlertCircle className="h-7 w-7 text-destructive" aria-hidden="true" />
                <p className="text-sm font-medium">Unable to load datasets</p>
                <p className="text-xs text-muted-foreground">
                  {datasetsQ.error instanceof Error
                    ? datasetsQ.error.message
                    : "Retry loading the dataset registry."}
                </p>
                <Button variant="outline" size="sm" onClick={() => void datasetsQ.refetch()}>
                  Retry
                </Button>
              </div>
            ) : datasets.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-muted/50 text-muted-foreground">
                  <Database className="h-5 w-5" aria-hidden="true" />
                </div>
                <h2 className="text-sm font-semibold">
                  {isProjectScoped
                    ? "No datasets attached to this project yet"
                    : "No datasets registered yet"}
                </h2>
                <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                  Drop files above, click Upload from Device, or use Browse Workstation to register data with SHA-256 tracking and PHI scanning.
                </p>
              </div>
            ) : filteredDatasets.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                <p className="text-sm font-medium">No matching datasets</p>
                <p className="text-xs text-muted-foreground">
                  Adjust your search query or filters to view other datasets.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setSearchQuery("");
                    setTierFilter("");
                    setProjectFilter("");
                    setUnreviewedPhiOnly(false);
                  }}
                >
                  Reset filters
                </Button>
              </div>
            ) : (
              <ul className="divide-y divide-border/60" role="listbox" aria-label="Datasets">
                {pageItems.map((ds) => {
                  const isSelected = selectedDs?.id === ds.id;
                  const isLinked = ds.storage_mode.toLowerCase().includes("link");
                  const unrevCount = ds.unreviewed_high_phi_count ?? 0;
                  const pilot = pilotReports[ds.id];
                  return (
                    <li
                      key={ds.id}
                      role="none"
                      data-testid={`dataset-row-${ds.id}`}
                      draggable={!isProjectScoped}
                      onDragStart={(e) => {
                        if (isProjectScoped) return;
                        setDraggingDatasetId(ds.id);
                        e.dataTransfer.setData("text/plain", ds.id);
                      }}
                      onDragEnd={() => {
                        setDraggingDatasetId(null);
                        setDragOverProjectId(null);
                      }}
                      className={cn(
                        "transition-colors",
                        isSelected
                          ? "bg-primary/[0.06] shadow-[inset_2px_0_0_var(--color-primary)]"
                          : "hover:bg-muted/40"
                      )}
                    >
                      <button
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => {
                          setSelectedDsId(ds.id);
                          if (confirmUnregisterId !== ds.id) setConfirmUnregisterId(null);
                        }}
                        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <Database
                              className={cn(
                                "h-3.5 w-3.5 shrink-0",
                                isSelected ? "text-primary" : "text-muted-foreground"
                              )}
                              aria-hidden="true"
                            />
                            <span className="truncate text-sm font-medium text-foreground">
                              {ds.name}
                            </span>
                            {unrevCount > 0 && (
                              <span
                                title={`${unrevCount} unreviewed high-severity PHI finding(s)`}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-danger-fill/40 bg-danger-fill/10 px-1.5 py-0 text-[10px] font-semibold text-danger tabular-nums"
                              >
                                <ShieldAlert className="h-2.5 w-2.5" aria-hidden="true" />
                                {unrevCount} PHI
                              </span>
                            )}
                            {pilot && (
                              <Status
                                tone={
                                  pilot.recommendation === "go"
                                    ? "success"
                                    : pilot.recommendation === "caution"
                                      ? "warning"
                                      : "danger"
                                }
                                className="text-[10px]"
                              >
                                {pilot.feasibility_score}/100
                              </Status>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              {isLinked ? (
                                <Link2 className="h-2.5 w-2.5" aria-hidden="true" />
                              ) : (
                                <Copy className="h-2.5 w-2.5" aria-hidden="true" />
                              )}
                              {ds.storage_mode}
                            </span>
                            <span>
                              {ds.file_count} {ds.file_count === 1 ? "file" : "files"} ·{" "}
                              {formatBytes(ds.size_bytes)}
                            </span>
                            <span className="font-mono">{ds.sha256_root.slice(0, 8)}</span>
                            {!isProjectScoped && (
                              <span>
                                {ds.projects.length === 0
                                  ? "Unassigned"
                                  : plural(ds.projects.length, "project")}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                              TIER_STYLES[ds.privacy_tier] ?? "border-border text-muted-foreground"
                            )}
                          >
                            {ds.privacy_tier}
                          </span>
                          <span className="text-[10px] text-muted-foreground tabular-nums">
                            {ds.updated_at ? formatRelativeTime(ds.updated_at) : "—"}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Pagination Footer */}
          {filteredDatasets.length > 0 && (
            <div
              data-testid="datasets-pagination"
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/15 px-3 py-2 text-xs text-muted-foreground"
            >
              <div className="flex items-center gap-2 tabular-nums">
                <span>
                  Showing{" "}
                  <strong className="text-foreground">
                    {startIdx + 1}–{endIdx}
                  </strong>{" "}
                  of <strong className="text-foreground">{filteredDatasets.length}</strong>
                </span>
                <select
                  aria-label="Datasets per page"
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="h-6 rounded border border-input bg-background px-1.5 text-xs text-foreground"
                >
                  {DATASET_PAGE_SIZE_OPTIONS.map((sz) => (
                    <option key={sz} value={sz}>
                      {sz} / page
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-1.5 tabular-nums">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 gap-1 px-2 text-xs"
                  disabled={safePage <= 1}
                  onClick={() => setPage(Math.max(1, safePage - 1))}
                >
                  <ChevronLeft className="h-3 w-3" />
                  Prev
                </Button>
                <span className="px-1 text-foreground">
                  {safePage} / {totalPages}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 gap-1 px-2 text-xs"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                >
                  Next
                  <ChevronRight className="h-3 w-3" />
                </Button>
              </div>
            </div>
          )}
        </section>

        {/* Right Pane: Tabbed Dataset Inspector */}
        <section
          aria-label="Dataset inspector"
          data-testid="dataset-inspector"
          className="flex flex-col rounded-xl border border-border bg-card lg:col-span-5 lg:min-h-[360px] lg:overflow-hidden"
        >
          {!selectedDs ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-xs text-muted-foreground">
              <Database className="mb-2.5 h-8 w-8 opacity-40" aria-hidden="true" />
              <p className="font-medium text-foreground">Select a dataset to inspect</p>
              <p className="mt-1 max-w-xs">
                Preview schema &amp; column PHI tags, review PHI findings, run pilot feasibility checks, or inspect provenance &amp; project links.
              </p>
            </div>
          ) : (
            <>
              {/* Inspector Header */}
              <div className="shrink-0 space-y-2 border-b border-border px-3.5 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-sm font-semibold text-foreground" title={selectedDs.name}>
                      {selectedDs.name}
                    </h2>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {selectedDs.file_count} files · {formatBytes(selectedDs.size_bytes)} ·{" "}
                      {selectedDs.storage_mode}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <select
                      aria-label={`Privacy tier for ${selectedDs.name}`}
                      value={selectedDs.privacy_tier}
                      disabled={patchDsM.isPending}
                      onChange={async (e) => {
                        const next = e.target.value as PrivacyTier;
                        let rationale = "";
                        if (selectedDs.privacy_tier === "restricted-phi" && next !== "restricted-phi") {
                          const answer = await askForText({
                            title: `Downgrade "${selectedDs.name}" to ${next}?`,
                            body: "It is marked restricted-phi now. Your rationale is logged in the audit attestations.",
                            confirmLabel: "Downgrade",
                            danger: true,
                            input: { label: "Brief rationale" },
                          });
                          if (answer === null) return;
                          rationale = answer;
                        }
                        patchDsM.mutate({
                          datasetId: selectedDs.id,
                          payload: { privacy_tier: next, rationale },
                        });
                      }}
                      className={cn(
                        "h-6 rounded-full border px-2 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        TIER_STYLES[selectedDs.privacy_tier] ?? ""
                      )}
                    >
                      <option value="public">public</option>
                      <option value="deidentified">deidentified</option>
                      <option value="restricted-phi">restricted-phi</option>
                    </select>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      aria-label="Expand schema preview fullscreen"
                      title="Expand schema fullscreen"
                      onClick={() => setSchemaFullscreen(true)}
                    >
                      <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:bg-danger-fill/10 hover:text-danger"
                      aria-label={`Unregister ${selectedDs.name}`}
                      title="Unregister dataset"
                      onClick={() =>
                        setConfirmUnregisterId(
                          confirmUnregisterId === selectedDs.id ? null : selectedDs.id
                        )
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                {confirmUnregisterId === selectedDs.id && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger-fill/40 bg-danger-fill/5 px-2.5 py-2 text-xs">
                    <span className="text-foreground">
                      Unregister <strong>{selectedDs.name}</strong>? External files stay untouched.
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-xs"
                        onClick={() => setConfirmUnregisterId(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        className="h-6 px-2 text-xs"
                        disabled={unregisterM.isPending}
                        onClick={() => unregisterM.mutate(selectedDs.id)}
                      >
                        Unregister
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              {/* Inspector Tabs */}
              <div
                role="tablist"
                onKeyDown={moveAndSelect}
                aria-label="Dataset inspector sections"
                className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2.5 pt-1.5"
              >
                {INSPECTOR_TABS.map((t) => {
                  const active = inspectorTab === t.id;
                  const phiBadge =
                    t.id === "phi" ? (selectedDs.unreviewed_high_phi_count ?? 0) : 0;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      id={`inspector-tab-${t.id}`}
                      aria-controls={`inspector-panel-${t.id}`}
                      data-testid={`inspector-tab-${t.id}`}
                      aria-selected={active}
                      tabIndex={active ? 0 : -1}
                      onClick={() => setInspectorTab(t.id)}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 pb-2 pt-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active
                          ? "border-primary text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <span>{t.label}</span>
                      {phiBadge > 0 && (
                        <span className="rounded-full bg-danger-fill/15 px-1.5 text-[10px] font-semibold text-danger tabular-nums">
                          {phiBadge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Scrollable Inspector Body */}
              <div
                role="tabpanel"
                id={`inspector-panel-${inspectorTab}`}
                aria-labelledby={`inspector-tab-${inspectorTab}`}
                className="ors-scroll p-3.5 text-xs lg:min-h-0 lg:flex-1 lg:overflow-y-auto"
              >
                {inspectorTab === "schema" && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 text-muted-foreground">
                      <span>
                        Format:{" "}
                        <strong className="font-medium text-foreground">
                          {selectedDs.schema.format || "unknown"}
                        </strong>
                        {selectedDs.schema.columns?.length
                          ? ` · ${plural(selectedDs.schema.columns.length, "column")}`
                          : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSchemaFullscreen(true)}
                        className="font-medium text-primary hover:underline"
                      >
                        Fullscreen →
                      </button>
                    </div>
                    {renderSchemaTable(selectedDs)}
                    {selectedDs.schema.modality_note && (
                      <p className="rounded-md bg-muted/40 p-2 text-muted-foreground">
                        {selectedDs.schema.modality_note}
                      </p>
                    )}
                  </div>
                )}

                {inspectorTab === "phi" && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">
                        {selectedDs.phi_findings.length > 0
                          ? plural(selectedDs.phi_findings.length, "PHI finding")
                          : "No PHI findings detected"}
                        {(selectedDs.unreviewed_high_phi_count ?? 0) > 0
                          ? ` · ${selectedDs.unreviewed_high_phi_count} unreviewed high`
                          : ""}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        disabled={rescanDsM.isPending}
                        onClick={() => rescanDsM.mutate(selectedDs.id)}
                      >
                        {rescanDsM.isPending
                          ? "Scanning..."
                          : selectedDs.phi_findings.length > 0
                            ? "Re-scan"
                            : "Scan for PHI"}
                      </Button>
                    </div>

                    {selectedDs.phi_findings.length > 0 ? (
                      <div className="space-y-2">
                        {selectedDs.phi_findings.map((f, idx) => {
                          const fKey = f.finding_hash ?? `${selectedDs.id}-${idx}`;
                          const isUnreviewed = !f.disposition || f.disposition === "unreviewed";
                          const isEditing = Boolean(
                            f.finding_hash && editingPhiHashes[f.finding_hash]
                          );
                          return (
                            <div
                              key={fKey}
                              className="space-y-1.5 rounded-lg border border-danger-fill/30 bg-danger-fill/5 p-2.5"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-1.5">
                                <div className="min-w-0">
                                  {f.column && (
                                    <code className="mr-1.5 rounded bg-background px-1 py-0.5 font-mono font-semibold text-danger">
                                      {f.column}
                                    </code>
                                  )}
                                  <span className="font-medium text-foreground">{f.kind}</span>
                                  {f.detail && (
                                    <span className="ml-1.5 text-muted-foreground">{f.detail}</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1">
                                  <Status
                                    tone={
                                      f.disposition === "dismissed_fp"
                                        ? "neutral"
                                        : f.disposition === "remediated"
                                          ? "success"
                                          : "danger"
                                    }
                                    className="capitalize"
                                  >
                                    {f.disposition ?? f.severity}
                                  </Status>
                                  {f.finding_hash && !isUnreviewed && !isEditing && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingPhiHashes((prev) => ({
                                          ...prev,
                                          [f.finding_hash!]: true,
                                        }))
                                      }
                                      className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                                    >
                                      Change
                                    </button>
                                  )}
                                </div>
                              </div>
                              {f.finding_hash && (isUnreviewed || isEditing) && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 px-2 text-xs"
                                    onClick={() =>
                                      decidePhiM.mutate({
                                        datasetId: selectedDs.id,
                                        findingHash: f.finding_hash!,
                                        decision: "dismissed_fp",
                                        column: f.column,
                                      })
                                    }
                                  >
                                    Not PHI (False Positive)
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 px-2 text-xs text-danger"
                                    onClick={() =>
                                      decidePhiM.mutate({
                                        datasetId: selectedDs.id,
                                        findingHash: f.finding_hash!,
                                        decision: "confirmed_phi",
                                        column: f.column,
                                        escalate: true,
                                      })
                                    }
                                  >
                                    Confirm PHI → Restrict
                                  </Button>
                                  {isEditing && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingPhiHashes((prev) => ({
                                          ...prev,
                                          [f.finding_hash!]: false,
                                        }))
                                      }
                                      className="px-1 text-xs text-muted-foreground hover:text-foreground"
                                    >
                                      Cancel
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="rounded-md border border-dashed border-border p-4 text-center text-muted-foreground">
                        Column headers and patterns look clean. Run Re-scan anytime after modifying source files.
                      </p>
                    )}

                    {selectedDs.phi_attestation?.basis && (
                      <div className="space-y-1 rounded-lg border border-border bg-muted/25 p-2.5">
                        <div className="font-medium text-foreground">PHI Attestation</div>
                        <div className="text-muted-foreground">
                          Basis: <span className="text-foreground">{selectedDs.phi_attestation.basis}</span>
                        </div>
                        {selectedDs.phi_attestation.note && (
                          <div className="text-muted-foreground">{selectedDs.phi_attestation.note}</div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {inspectorTab === "pilot" && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        disabled={pilotingId === selectedDs.id}
                        onClick={() => pilotM.mutate(selectedDs.id)}
                      >
                        <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                        {pilotingId === selectedDs.id ? "Checking..." : "Run Pilot Check"}
                      </Button>
                      <AgentPromptButton
                        prompt={agentPrompts.gradeDataset(firstProjSlugForSelected, selectedDs.name)}
                        label="Grade Feasibility via Agent"
                        size="sm"
                        variant="outline"
                      />
                    </div>

                    {pilotReports[selectedDs.id] ? (
                      (() => {
                        const pilot = pilotReports[selectedDs.id];
                        return (
                          <div className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-foreground">
                                {slug ? (
                                  <ProjectFileLink slug={slug} path={pilot.file} forceExists />
                                ) : (
                                  <span className="font-mono">{pilot.file}</span>
                                )}
                              </span>
                              <div className="flex items-center gap-1.5 tabular-nums">
                                <span className="font-semibold text-foreground">
                                  {pilot.feasibility_score}/100
                                </span>
                                <Status
                                  tone={
                                    pilot.recommendation === "go"
                                      ? "success"
                                      : pilot.recommendation === "caution"
                                        ? "warning"
                                        : "danger"
                                  }
                                  className="capitalize"
                                >
                                  {pilot.recommendation}
                                </Status>
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-muted-foreground tabular-nums">
                              <div>
                                Sampled rows:{" "}
                                <strong className="text-foreground">{pilot.sampled_rows}</strong>
                              </div>
                              <div>
                                Columns:{" "}
                                <strong className="text-foreground">{pilot.column_count}</strong>
                              </div>
                              <div>
                                Missing:{" "}
                                <strong className="text-foreground">{pilot.missing_pct}%</strong>
                              </div>
                              <div>
                                Group ID:{" "}
                                <strong className="text-foreground">
                                  {pilot.has_group_id ? "Detected" : "None"}
                                </strong>
                              </div>
                            </div>
                            {pilot.warnings.length > 0 && (
                              <ul className="list-disc space-y-0.5 pl-4 text-warning">
                                {pilot.warnings.map((w, idx) => (
                                  <li key={idx}>{w}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        );
                      })()
                    ) : (
                      <p className="rounded-md border border-dashed border-border p-4 text-center text-muted-foreground">
                        Run a deterministic pilot check to inspect missingness, group IDs, and schema readiness before full analysis.
                      </p>
                    )}
                  </div>
                )}

                {inspectorTab === "provenance" && (
                  <div className="space-y-3">
                    <dl className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                      <div>
                        <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                          Canonical Path
                        </dt>
                        <dd className="mt-0.5 flex items-center justify-between gap-2">
                          <code className="min-w-0 truncate font-mono text-foreground" title={selectedDs.local_path}>
                            {selectedDs.local_path}
                          </code>
                          <button
                            type="button"
                            onClick={() =>
                              void copyToClipboard(selectedDs.local_path, { label: "Dataset path" })
                            }
                            className="shrink-0 text-primary hover:underline"
                          >
                            Copy
                          </button>
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                          SHA-256 Root
                        </dt>
                        <dd className="mt-0.5 flex items-center justify-between gap-2">
                          <code className="min-w-0 truncate font-mono text-foreground" title={selectedDs.sha256_root}>
                            {selectedDs.sha256_root}
                          </code>
                          <button
                            type="button"
                            onClick={() =>
                              void copyToClipboard(selectedDs.sha256_root, { label: "SHA-256 hash" })
                            }
                            className="shrink-0 text-primary hover:underline"
                          >
                            Copy
                          </button>
                        </dd>
                      </div>
                      <div className="grid grid-cols-2 gap-2 pt-1 tabular-nums">
                        <div>
                          <dt className="text-[11px] text-muted-foreground">Source</dt>
                          <dd className="font-medium text-foreground">{selectedDs.source_kind}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-muted-foreground">Storage Mode</dt>
                          <dd className="font-medium text-foreground">{selectedDs.storage_mode}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-muted-foreground">Created</dt>
                          <dd className="font-medium text-foreground">
                            {selectedDs.created_at ? formatRelativeTime(selectedDs.created_at) : "—"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-muted-foreground">Updated</dt>
                          <dd className="font-medium text-foreground">
                            {selectedDs.updated_at ? formatRelativeTime(selectedDs.updated_at) : "—"}
                          </dd>
                        </div>
                      </div>
                    </dl>

                    <div className="space-y-2">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        Linked Projects
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {selectedDs.projects.length === 0 ? (
                          <span className="italic text-muted-foreground">Unassigned (shared catalog)</span>
                        ) : (
                          selectedDs.projects.map((p) => {
                            const pObj = projectNameById.get(p.project_id);
                            return (
                              <RemovableChip
                                key={p.project_id}
                                removeLabel={`Detach from ${pObj?.name ?? p.project_id}`}
                                onRemove={() =>
                                  detachProjM.mutate({
                                    datasetId: selectedDs.id,
                                    projectId: p.project_id,
                                  })
                                }
                              >
                                {pObj?.name ?? p.project_id.slice(0, 8)}
                              </RemovableChip>
                            );
                          })
                        )}
                      </div>
                      {projects.some(
                        (pr) => !selectedDs.projects.some((dp) => dp.project_id === pr.id)
                      ) && (
                        <select
                          key={selectedDs.id}
                          aria-label={`Share ${selectedDs.name} with another project`}
                          value=""
                          disabled={attachProjM.isPending}
                          onChange={(e) => {
                            if (e.target.value) {
                              attachProjM.mutate({
                                datasetId: selectedDs.id,
                                projectId: e.target.value,
                              });
                            }
                          }}
                          className="h-7 w-full rounded-md border border-dashed border-border bg-background px-2 text-xs text-muted-foreground"
                        >
                          <option value="">+ Share with another project (zero duplication)…</option>
                          {projects
                            .filter(
                              (pr) => !selectedDs.projects.some((dp) => dp.project_id === pr.id)
                            )
                            .map((pr) => (
                              <option key={pr.id} value={pr.id}>
                                {pr.name}
                              </option>
                            ))}
                        </select>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Schema Fullscreen Modal */}
      {selectedDs && (
        <FullscreenModal
          open={schemaFullscreen}
          title={`Schema & Sample Rows — ${selectedDs.name}`}
          onClose={() => setSchemaFullscreen(false)}
          bodyClassName="ors-scroll overflow-auto p-5 text-xs"
        >
          {renderSchemaTable(selectedDs)}
        </FullscreenModal>
      )}

      {/* Discover Open Datasets Modal */}
      <DiscoverDatasetsModal
        key={slug ?? "global"}
        open={discoverOpen}
        slug={slug}
        onClose={() => setDiscoverOpen(false)}
      />

      {/* Local workstation filesystem browser */}
      <LocalFsBrowserModal
        open={fsModalOpen}
        onClose={() => setFsModalOpen(false)}
        onSelect={handleLocalSelect}
        title="Browse Workstation Files & Folders"
      />

      {/* Unified Storage Choice Modal after picking from LocalFsBrowserModal */}
      {pendingLocal &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={importDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Configure workstation dataset import"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px] focus:outline-none"
            onClick={(e) => {
              if (e.target === e.currentTarget && !ingestLocalM.isPending) {
                setPendingLocal(null);
              }
            }}
          >
            <div className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl">
              <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/30 px-5 py-4">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary">
                    {pendingLocal.is_dir ? (
                      <Folder className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <File className="h-4 w-4" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold">Register Workstation Dataset</h2>
                    <code className="block truncate font-mono text-xs text-muted-foreground">
                      {pendingLocal.path}
                    </code>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Close modal"
                  disabled={ingestLocalM.isPending}
                  onClick={() => setPendingLocal(null)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>

              <div className="space-y-5 p-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="choice-label-input" className="block text-xs font-medium">
                      Dataset Label
                    </label>
                    <Input
                      id="choice-label-input"
                      value={choiceName}
                      onChange={(e) => setChoiceName(e.target.value)}
                      placeholder="Dataset label"
                    />
                  </div>
                  <div className="space-y-1.5">
                    {isProjectScoped ? (
                      <span className="block text-xs font-medium">Target Project</span>
                    ) : (
                      <label htmlFor="choice-project-select" className="block text-xs font-medium">
                        Target Project
                      </label>
                    )}
                    {isProjectScoped ? (
                      <div
                        data-testid="modal-scoped-project-readonly"
                        className="flex h-9 items-center gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-3 text-xs font-medium text-foreground"
                      >
                        <Link2 className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span className="truncate">
                          Auto-attached to {activeProj?.name ?? slug}
                        </span>
                      </div>
                    ) : (
                      <select
                        id="choice-project-select"
                        value={choiceProject}
                        onChange={(e) => setChoiceProject(e.target.value)}
                        className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        <option value="">Unassigned (global registry)</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.slug}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                {/* Privacy Tier radio cards */}
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium">
                    <span>Privacy Tier</span>
                    <InfoTooltip
                      title="Privacy Tier Enforcement"
                      content="Privacy tier governs which AI models and MCP tools may access this dataset's contents."
                    />
                  </div>
                  <div
                    className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
                    role="radiogroup"
                    onKeyDown={moveAndSelect}
                    aria-label="Privacy Tier"
                  >
                    {PRIVACY_TIERS.map((t) => {
                      const active = choiceTier === t.value;
                      return (
                        <div
                          key={t.value}
                          className={cn(
                            "relative flex flex-col items-start rounded-lg border transition-colors",
                            active
                              ? "border-primary bg-primary/5"
                              : "border-border bg-background hover:bg-muted/50"
                          )}
                        >
                          <button
                            type="button"
                            role="radio"
                            aria-checked={active}
                            tabIndex={active ? 0 : -1}
                            onClick={() => setChoiceTier(t.value)}
                            className="flex h-full w-full flex-col items-start gap-1 rounded-lg p-3 pr-8 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span className="text-xs font-semibold text-foreground">{t.label}</span>
                            <span className="text-xs leading-snug text-muted-foreground">
                              {t.summary}
                            </span>
                          </button>
                          <InfoTooltip
                            title={`Privacy Tier: ${t.label}`}
                            content={t.tooltip}
                            className="absolute right-2.5 top-2.5"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Storage Mode radio cards */}
                <div className="space-y-2">
                  <div className="text-xs font-medium">Storage Mode</div>
                  <div
                    className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
                    role="radiogroup"
                    onKeyDown={moveAndSelect}
                    aria-label="Storage Mode"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={choiceMode === "link"}
                      tabIndex={choiceMode === "link" ? 0 : -1}
                      onClick={() => setChoiceMode("link")}
                      className={cn(
                        "flex flex-col items-start gap-1 rounded-lg border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        choiceMode === "link"
                          ? "border-primary bg-primary/5"
                          : "border-border bg-background hover:bg-muted/50"
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <Link2 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                        <span>Link Zero-Copy (Recommended)</span>
                      </div>
                      <span className="text-xs leading-snug text-muted-foreground">
                        Instant read-only symlink with 0 extra disk space used.
                      </span>
                    </button>

                    <button
                      type="button"
                      role="radio"
                      aria-checked={choiceMode === "copy"}
                      tabIndex={choiceMode === "copy" ? 0 : -1}
                      onClick={() => setChoiceMode("copy")}
                      className={cn(
                        "flex flex-col items-start gap-1 rounded-lg border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        choiceMode === "copy"
                          ? "border-primary bg-primary/5"
                          : "border-border bg-background hover:bg-muted/50"
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <Copy className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                        <span>Import Managed Copy</span>
                      </div>
                      <span className="text-xs leading-snug text-muted-foreground">
                        Isolated copy inside Studio with SHA-256 hash &amp; upload attestation.
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-border bg-muted/25 px-5 py-3">
                <Button
                  type="button"
                  variant="outline"
                  disabled={ingestLocalM.isPending}
                  onClick={() => setPendingLocal(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={ingestLocalM.isPending}
                  onClick={() => ingestLocalM.mutate()}
                  data-testid="confirm-ingest-local-btn"
                >
                  {ingestLocalM.isPending
                    ? choiceMode === "link"
                      ? "Linking..."
                      : "Importing..."
                    : choiceMode === "link"
                      ? "Link Zero-Copy"
                      : "Import Managed Copy"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

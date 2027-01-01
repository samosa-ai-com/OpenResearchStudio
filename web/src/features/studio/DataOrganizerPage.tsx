import { useEffect, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  ExternalLink,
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
import { RemovableChip, Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FullscreenModal } from "@/components/ui/FullscreenModal";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { plural } from "@/lib/labels";
import { safeExternalHref } from "@/lib/urls";
import { askForText, askToConfirm, askToDiscard } from "@/components/ui/ask";
import { pushToast } from "@/components/ui/toast";
import { useDialog } from "@/lib/useDialog";
import { moveAndSelect } from "@/lib/moveFocus";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { ProjectFileLink } from "./AutoLinkProjectFiles";
import { LocalFsBrowserModal } from "./LocalFsBrowserModal";
import {
  formatBytes,
  studioApi,
  TIER_STYLES,
  type DatasetItem,
  type ProjectSummary,
} from "./studioApi";

type PrivacyTier = "public" | "deidentified" | "restricted-phi";
type StorageMode = "link" | "copy";

interface SelectedLocalItem {
  path: string;
  name: string;
  is_dir: boolean;
}

interface DiscoveredDataset {
  source: string;
  dataset_id: string;
  title: string;
  doi?: string;
  license?: string;
  downloads?: number;
  url: string;
}

interface MinedPaperRef {
  title: string;
  year: number | null;
  venue: string;
  doi: string | null;
  pmid: string | null;
  citation_count: number;
  publisher_url: string;
  from_saved_library: boolean;
  code_urls: string[];
  code_url_detected: boolean;
  metric_snippets: string[];
}

interface MinedDatasetCandidate {
  dataset_key: string;
  name: string;
  registry: string;
  url: string | null;
  access_type: "open" | "open_account" | "credentialed" | "unverified" | string;
  modality: string;
  source_confidence: string;
  lookup_query: string;
  papers: MinedPaperRef[];
  paper_count: number;
  total_citations: number;
  code_available_papers: number;
  comparison_note: string;
}

interface MinedLiteratureResponse {
  topic: string;
  queries_run: string[];
  papers_analyzed: number;
  saved_papers_scanned: number;
  papers_with_datasets: number;
  datasets: MinedDatasetCandidate[];
  errors: Array<{ source: string; error: string }>;
}

const ACCESS_BADGE_MAP: Record<string, { label: string; variant: "success" | "warning" | "neutral" }> = {
  open: { label: "Open Download", variant: "success" },
  open_account: { label: "Account Required", variant: "warning" },
  credentialed: { label: "Credentialed DUA", variant: "neutral" },
  unverified: { label: "Verify URL", variant: "neutral" },
};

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

export default function DataOrganizerPage() {
  const { slug } = useParams();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tier, setTier] = useState<PrivacyTier>("deidentified");
  const [dragOver, setDragOver] = useState(false);
  const [draggingDatasetId, setDraggingDatasetId] = useState<string | null>(null);
  const [dragOverProjectId, setDragOverProjectId] = useState<string | null>(null);
  const [selectedDsId, setSelectedDsId] = useState<string | null>(null);
  const setSelectedDs = (item: DatasetItem | null) => setSelectedDsId(item?.id ?? null);
  const [expandedPhiId, setExpandedPhiId] = useState<string | null>(null);
  const [editingPhiHashes, setEditingPhiHashes] = useState<Record<string, boolean>>({});
  const [schemaFullscreen, setSchemaFullscreen] = useState(false);
  const [confirmUnregisterId, setConfirmUnregisterId] = useState<string | null>(null);
  const [pilotReports, setPilotReports] = useState<Record<string, PilotReport>>({});
  const [pilotingId, setPilotingId] = useState<string | null>(null);

  // Open dataset discovery panel (Literature benchmark mining + Zenodo/HF/OpenML)
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [discoverTab, setDiscoverTab] = useState<"literature" | "repos">("literature");
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverResults, setDiscoverResults] = useState<DiscoveredDataset[]>([]);
  const [discoverErrors, setDiscoverErrors] = useState<Array<{ source: string; error: string }>>([]);
  const [minedData, setMinedData] = useState<MinedLiteratureResponse | null>(null);
  const [expandedMinedKey, setExpandedMinedKey] = useState<string | null>(null);

  // Workstation local file/folder picker + unified storage choice modal
  const [fsModalOpen, setFsModalOpen] = useState(false);
  const [pendingLocal, setPendingLocal] = useState<SelectedLocalItem | null>(null);
  const [choiceName, setChoiceName] = useState("");
  const [choiceProject, setChoiceProject] = useState(slug ?? "");
  const [choiceTier, setChoiceTier] = useState<PrivacyTier>("deidentified");
  const [choiceMode, setChoiceMode] = useState<StorageMode>("link");

  useEffect(() => {
    setChoiceProject(slug ?? "");
  }, [slug]);

  const projectsQ = useQuery({
    queryKey: ["studio", "projects"],
    queryFn: () => studioApi.get<{ projects: ProjectSummary[] }>("/projects"),
  });

  const datasetsQ = useQuery({
    queryKey: ["studio", "datasets"],
    queryFn: () => studioApi.get<{ datasets: DatasetItem[] }>("/datasets"),
  });

  const openRequestsQ = useQuery({
    queryKey: ["studio", "human-requests", "open", slug ?? "all"],
    queryFn: () =>
      studioApi.get<{ requests: Array<{ id: string; title: string; kind: string; priority: string }> }>(
        `/human-requests?status=open${slug ? `&project_id=${encodeURIComponent(slug)}` : ""}`
      ),
  });
  const openDatasetReqs = (openRequestsQ.data?.requests ?? []).filter(
    (r) => r.kind === "dataset_download" || r.kind === "file_upload"
  );

  const uploadM = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("name", file.name);
      fd.append("privacy_tier", tier);
      if (slug) fd.append("project_id", slug);
      return studioApi.post<{ dataset: DatasetItem }>("/datasets/upload", fd);
    },
    onSuccess: (res) => {
      pushToast(`Uploaded ${res.dataset.name} (${res.dataset.privacy_tier})`);
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const ingestLocalM = useMutation({
    mutationFn: () => {
      if (!pendingLocal) throw new Error("No workstation item selected");
      return studioApi.post<{ dataset: DatasetItem }>("/datasets/ingest-local", {
        local_path: pendingLocal.path,
        name: choiceName.trim() || pendingLocal.name,
        project_id: choiceProject || null,
        privacy_tier: choiceTier,
        mode: choiceMode,
      });
    },
    onSuccess: (res) => {
      const verb = choiceMode === "link" ? "Linked zero-copy" : "Imported managed copy";
      pushToast(`${verb}: ${res.dataset.name} (${res.dataset.privacy_tier})`);
      setPendingLocal(null);
      setChoiceName("");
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
    onSuccess: () => {
      pushToast("Reassigned dataset across projects (no duplication)");
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const discoverM = useMutation({
    mutationFn: () =>
      studioApi.post<{
        topic: string;
        candidates: DiscoveredDataset[];
        errors: Array<{ source: string; error: string }>;
      }>("/datasets/discover", { query: discoverQuery.trim(), limit_per_source: 4 }),
    onSuccess: (res) => {
      setDiscoverResults(res.candidates ?? []);
      setDiscoverErrors(res.errors ?? []);
      pushToast(`Found ${plural((res.candidates ?? []).length, "candidate open dataset")}`);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const mineLitM = useMutation({
    mutationFn: (opts: { query: string; includeSavedOnly?: boolean }) =>
      studioApi.post<MinedLiteratureResponse>("/datasets/mine-literature", {
        query: opts.includeSavedOnly ? "" : opts.query.trim(),
        project_id: slug ?? null,
        include_saved_papers: true,
        limit_per_source: 8,
      }),
    onSuccess: (res) => {
      setMinedData(res);
      pushToast(
        `Scanned ${plural(res.papers_analyzed, "paper")} · found ${plural(res.datasets.length, "benchmark dataset")}`
      );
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
      payload: { privacy_tier?: PrivacyTier; name?: string };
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
    onSuccess: () => {
      pushToast("Unregistered dataset (external files preserved)");
      setConfirmUnregisterId(null);
      void qc.invalidateQueries({ queryKey: ["studio", "datasets"] });
      void qc.invalidateQueries({ queryKey: ["studio", "projects"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const handleFileDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    for (const f of files) uploadM.mutate(f);
  };

  const handleLocalSelect = (entry: SelectedLocalItem) => {
    setPendingLocal(entry);
    setChoiceName(entry.name);
    setChoiceProject(slug ?? "");
    setChoiceTier(tier);
    setChoiceMode("link");
  };

  const projects = projectsQ.data?.projects ?? [];
  const allDatasets = datasetsQ.data?.datasets ?? [];
  const selectedDs = selectedDsId ? allDatasets.find((d) => d.id === selectedDsId) ?? null : null;
  const activeProj = projects.find((p) => p.slug === slug);
  const datasets = activeProj
    ? allDatasets.filter((d) => d.projects.some((p) => p.project_id === activeProj.id))
    : allDatasets;

  const decidePhiM = useMutation({
    mutationFn: ({ datasetId, findingHash, decision, column, escalate }: { datasetId: string; findingHash: string; decision: string; column?: string; escalate?: boolean }) =>
      studioApi.post(`/datasets/${datasetId}/phi-findings/${findingHash}/decide`, {
        decision,
        column,
        escalate_dataset: Boolean(escalate),
        note: decision === "dismissed_fp" ? "Dismissed as false positive by researcher" : "Confirmed PHI by researcher",
      }),
    onSuccess: (_, vars) => {
      pushToast(vars.decision === "dismissed_fp" ? "Marked Not PHI (false positive)" : "Confirmed PHI — egress locked");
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

  const projectNameById = new Map(projects.map((p) => [p.id, p]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              Data Organizer {activeProj ? `— ${activeProj.name}` : "(All Projects)"}
            </h1>
            <InfoTooltip
              title="Zero-Copy & Privacy Governance"
              content="Register datasets via browser upload or workstation browsing. Studio hashes every dataset with SHA-256, scans column headers for PHI, and enforces privacy tiers at the MCP gateway."
            />
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Upload from your browser, browse workstation files zero-copy, or drag dataset cards onto any project below to reassign without duplication.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/servers?category=data"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted"
          >
            <Server className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            Connect Data MCPs →
          </Link>
          <AgentPromptButton
            prompt={agentPrompts.addDataset(slug)}
            label="Ask Agent to Add Data"
            testId="ask-agent-add-data"
          />
        </div>
      </div>

      {/* Unified Add Data Card & Dropzone */}
      {openDatasetReqs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-fill/40 bg-warning-fill/10 px-4 py-2.5 text-xs text-warning">
          <div className="flex min-w-0 items-center gap-2">
            <Inbox className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <span className="truncate font-medium">
              {plural(openDatasetReqs.length, "agent data request")} waiting for your upload or download:{" "}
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

      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-4">
          <div className="flex items-center gap-2">
            <CardTitle className="text-base">Add Data</CardTitle>
            <InfoTooltip
              title="Device Upload vs Workstation Browse"
              content="Upload from This Device streams files through your browser into a managed copy (ideal from a laptop or Tailscale client). Browse Workstation Files & Folders lets you pick an existing server path and choose Link Zero-Copy or Import Managed Copy — no manual path typing."
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">Upload tier:</span>
            <div
              role="radiogroup" onKeyDown={moveAndSelect}
              aria-label="Default upload privacy tier"
              className="flex flex-wrap items-center gap-1.5"
            >
              {PRIVACY_TIERS.map((t) => {
                const active = tier === t.value;
                return (
                  <div key={t.value} className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active ? 0 : -1}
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
                    <InfoTooltip title={`Privacy Tier: ${t.label}`} content={t.tooltip} />
                  </div>
                );
              })}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleFileDrop}
            data-testid="dataset-dropzone"
            className={cn(
              "flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-9 text-center transition-colors",
              dragOver
                ? "border-primary bg-primary/5"
                : "border-border bg-muted/20 hover:border-muted-foreground/40"
            )}
          >
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-background text-primary">
              <Upload className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium text-foreground">
              {uploadM.isPending
                ? "Uploading and scanning dataset..."
                : "Drop CSV, TSV, ZIP, EDF, or media files here"}
            </p>
            <p className="mt-1 max-w-lg text-xs text-muted-foreground">
              Files are hashed with SHA-256 and scanned for PHI headers before being exposed to connected agents.
            </p>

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

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Button
                type="button"
                disabled={uploadM.isPending}
                onClick={() => fileInputRef.current?.click()}
              >
                <HardDriveUpload className="h-4 w-4" />
                Upload from This Device
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setFsModalOpen(true)}
                data-testid="browse-workstation-btn"
              >
                <FolderSearch className="h-4 w-4" />
                Browse Workstation Files & Folders
              </Button>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            Uploads from your browser always create a managed copy (with SHA-256 & PHI scan). Use{" "}
            <strong className="font-medium text-foreground">Browse Workstation Files & Folders</strong>{" "}
            to choose Link Zero-Copy vs Managed Copy.
          </p>
        </CardContent>
      </Card>

      {/* Collapsible Open Dataset Discovery (Literature Mining + Direct Repositories) */}
      <Card>
        <CardHeader className="py-3.5">
          <button
            type="button"
            aria-expanded={discoverOpen}
            onClick={() => setDiscoverOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
          >
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
              <span className="text-sm font-semibold">
                Discover Open Datasets (From Similar Papers &amp; Repositories)
              </span>
            </div>
            {discoverOpen ? (
              <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            )}
          </button>
        </CardHeader>
        {discoverOpen && (
          <CardContent className="space-y-3.5 border-t border-border/70 pt-4">
            {/* 2-Tab Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist" onKeyDown={moveAndSelect}
                aria-label="Dataset discovery mode"
                className="inline-flex rounded-lg border border-border bg-muted p-0.5 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={discoverTab === "literature"}
                  tabIndex={discoverTab === "literature" ? 0 : -1}
                  onClick={() => setDiscoverTab("literature")}
                  className={cn(
                    "rounded-md px-3 py-1 font-medium transition-colors",
                    discoverTab === "literature"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  From Similar Papers (Benchmark Mining)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={discoverTab === "repos"}
                  tabIndex={discoverTab === "repos" ? 0 : -1}
                  onClick={() => setDiscoverTab("repos")}
                  className={cn(
                    "rounded-md px-3 py-1 font-medium transition-colors",
                    discoverTab === "repos"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  Direct Repositories (Zenodo / HF / OpenML)
                </button>
              </div>
              <AgentPromptButton
                prompt={agentPrompts.mineLiteratureDatasets(slug)}
                label="Ask Agent to Mine Benchmarks"
                size="xs"
                variant="outline"
              />
            </div>

            {discoverTab === "literature" ? (
              <div className="space-y-3">
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (discoverQuery.trim() || slug) {
                      mineLitM.mutate({ query: discoverQuery });
                    }
                  }}
                >
                  <Input
                    value={discoverQuery}
                    onChange={(e) => setDiscoverQuery(e.target.value)}
                    placeholder="Topic e.g. Parkinson voice classification, EEG seizure detection, sleep staging..."
                    className="min-w-[240px] flex-1"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={mineLitM.isPending || (!discoverQuery.trim() && !slug)}
                  >
                    <Search className="h-3.5 w-3.5" />
                    {mineLitM.isPending ? "Mining..." : "Mine Similar Papers"}
                  </Button>
                  {slug && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={mineLitM.isPending}
                      onClick={() => mineLitM.mutate({ query: "", includeSavedOnly: true })}
                    >
                      Mine Saved Project Papers
                    </Button>
                  )}
                </form>

                {minedData && (
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
                    <span>
                      Analyzed <strong className="text-foreground">{minedData.papers_analyzed}</strong> papers
                      {minedData.saved_papers_scanned > 0
                        ? ` (${minedData.saved_papers_scanned} from saved library)`
                        : ""}
                    </span>
                    <span>
                      · <strong className="text-foreground">{minedData.papers_with_datasets}</strong> mentioned datasets
                    </span>
                    <span>
                      · <strong className="text-foreground">{minedData.datasets.length}</strong> unique benchmarks
                    </span>
                  </div>
                )}

                {minedData && minedData.errors.length > 0 && (
                  <div className="flex flex-wrap gap-2 text-xs text-warning">
                    {minedData.errors.map((err, idx) => (
                      <span
                        key={`${err.source}-${idx}`}
                        
                      >
                        {err.source}: {err.error}
                      </span>
                    ))}
                  </div>
                )}

                {minedData && minedData.datasets.length > 0 ? (
                  <div className="space-y-2.5">
                    {minedData.datasets.map((ds) => {
                      const accessMeta = ACCESS_BADGE_MAP[ds.access_type] ?? ACCESS_BADGE_MAP.unverified;
                      const expanded = expandedMinedKey === ds.dataset_key;
                      const benchmarkPrompt = [
                        `Download and register the literature-mined benchmark dataset "${ds.name}" (${ds.registry}) into OpenResearchStudio${slug ? ` project \`${slug}\`` : ""}.`,
                        ds.url ? `- Official URL: ${ds.url}` : `- Verify official download URL for: ${ds.lookup_query}`,
                        `- Access tier: \`${ds.access_type}\` | Used by ${ds.paper_count} similar paper(s) (${ds.total_citations} total citations).`,
                        "1. Load skill `ors:baseline-comparison-and-replication` via `studio__skills_load`.",
                        "2. Verify license and run `studio__scan_phi` before registering with `studio__link_local_dataset`.",
                        "3. Record prior studies in `protocol/baseline_comparison.md` (Tier 1 direct re-run if code is reproducible, Tier 2 faithful re-implementation, or Tier 3 audited reported-number comparison disclosing exact split/leakage differences).",
                      ].join("\n");

                      return (
                        <div
                          key={ds.dataset_key}
                          className="rounded-lg border border-border bg-background p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {ds.url ? (
                                  <a
                                    href={safeExternalHref(ds.url)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 font-semibold text-foreground hover:text-primary hover:underline"
                                  >
                                    <span>{ds.name}</span>
                                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  </a>
                                ) : (
                                  <span className="font-semibold text-foreground">{ds.name}</span>
                                )}
                                <Tag>
                                  {ds.registry}
                                </Tag>
                                <Status tone={accessMeta.variant}>
                                  {accessMeta.label}
                                </Status>
                                {ds.modality && ds.modality !== "unknown" && (
                                  <Tag>
                                    {ds.modality}
                                  </Tag>
                                )}
                              </div>
                              <p className="text-xs leading-relaxed text-muted-foreground">
                                {ds.comparison_note}
                              </p>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedMinedKey(expanded ? null : ds.dataset_key)
                                }
                                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                              >
                                {expanded ? (
                                  <ChevronDown className="h-3 w-3" />
                                ) : (
                                  <ChevronRight className="h-3 w-3" />
                                )}
                                Used by {plural(ds.paper_count, "similar paper")} · {ds.total_citations.toLocaleString()} citations
                              </button>
                            </div>
                            <AgentPromptButton
                              prompt={benchmarkPrompt}
                              label="Copy Download & Benchmark Prompt"
                              size="xs"
                              variant="secondary"
                            />
                          </div>

                          {expanded && (
                            <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5">
                              {ds.papers.map((p, idx) => (
                                <div
                                  key={`${p.doi ?? p.title}-${idx}`}
                                  className="space-y-1 rounded border border-border/60 bg-muted/20 p-2 text-xs"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {p.publisher_url ? (
                                      <a
                                        href={safeExternalHref(p.publisher_url)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="font-medium text-foreground hover:text-primary hover:underline"
                                      >
                                        {p.title}
                                      </a>
                                    ) : (
                                      <span className="font-medium text-foreground">{p.title}</span>
                                    )}
                                    {p.year && <span className="text-muted-foreground">({p.year})</span>}
                                    {p.from_saved_library && (
                                      <Tag>
                                        Saved library
                                      </Tag>
                                    )}
                                    {p.code_url_detected && (
                                      <Tag>
                                        Code linked
                                      </Tag>
                                    )}
                                    <span className="text-muted-foreground tabular-nums">
                                      {p.citation_count} cites
                                    </span>
                                  </div>
                                  {p.metric_snippets.length > 0 && (
                                    <p className="text-muted-foreground italic">
                                      &ldquo;{p.metric_snippets[0]}&rdquo;
                                    </p>
                                  )}
                                  {p.code_urls.length > 0 && (
                                    <div className="flex flex-wrap gap-2">
                                      {p.code_urls.map((cu) => (
                                        <a
                                          key={cu}
                                          href={safeExternalHref(cu)}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="font-mono text-xs text-primary hover:underline"
                                        >
                                          {cu}
                                        </a>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : mineLitM.isSuccess ? (
                  <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    No open benchmark datasets matched those papers. Try broader keywords or switch to Direct Repositories.
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="space-y-3">
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (discoverQuery.trim()) discoverM.mutate();
                  }}
                >
                  <Input
                    value={discoverQuery}
                    onChange={(e) => setDiscoverQuery(e.target.value)}
                    placeholder="Search e.g. gait kinematics, EEG sleep, parkinson voice..."
                    className="min-w-[220px] flex-1"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!discoverQuery.trim() || discoverM.isPending}
                  >
                    <Search className="h-3.5 w-3.5" />
                    {discoverM.isPending ? "Searching..." : "Discover"}
                  </Button>
                </form>

                {discoverErrors.length > 0 && (
                  <div className="flex flex-wrap gap-2 text-xs text-warning">
                    {discoverErrors.map((err) => (
                      <span
                        key={err.source}
                        
                      >
                        {err.source}: {err.error}
                      </span>
                    ))}
                  </div>
                )}

                {discoverResults.length > 0 ? (
                  <div className="space-y-2">
                    {discoverResults.map((cand) => {
                      const downloadPrompt = [
                        `Download and register the open dataset "${cand.title}" from ${cand.source} into OpenResearchStudio${slug ? ` project \`${slug}\`` : ""}.`,
                        `- URL: ${cand.url}`,
                        cand.doi ? `- DOI: ${cand.doi}` : "",
                        "1. Verify license and check for PHI headers before linking or registering.",
                        "2. Download into an approved local directory and register via `studio__link_local_dataset` (tier: `public`).",
                      ]
                        .filter(Boolean)
                        .join("\n");
                      return (
                        <div
                          key={`${cand.source}:${cand.dataset_id}`}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-background px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Tag className="capitalize">
                                {cand.source}
                              </Tag>
                              <a
                                href={safeExternalHref(cand.url)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground hover:text-primary hover:underline"
                              >
                                <span className="truncate">{cand.title}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                              </a>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                              {cand.license && <span>License: {cand.license}</span>}
                              {typeof cand.downloads === "number" && (
                                <span>{cand.downloads.toLocaleString()} downloads</span>
                              )}
                              {cand.doi && <span className="font-mono">{cand.doi}</span>}
                            </div>
                          </div>
                          <AgentPromptButton
                            prompt={downloadPrompt}
                            label="Copy Download Prompt"
                            size="xs"
                            variant="secondary"
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : discoverM.isSuccess ? (
                  <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    No matching open datasets returned. Try broader keywords.
                  </p>
                ) : null}
              </div>
            )}
          </CardContent>
        )}
      </Card>

      {/* Zero-duplication project drop targets */}
      {projects.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <span>Drop targets — drag any dataset card onto a project</span>
            <InfoTooltip
              title="Zero-Duplication Reassignment"
              content="Dragging a dataset onto another project updates its project link in the Studio registry without duplicating files on disk. Large cohorts stay stored in one canonical location."
            />
          </div>
          <div className="flex flex-wrap gap-2">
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
                    "inline-flex items-center gap-1.5 rounded-lg border bg-card px-3 py-2 text-xs transition-colors",
                    isDropActive
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border hover:border-primary/50"
                  )}
                >
                  <FolderInput className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <Link to={`/projects/${p.slug}/data`} className="font-medium hover:underline">
                    {p.name}
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dataset cards */}
      {datasetsQ.isPending ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-busy="true">
          {Array.from({ length: 2 }).map((_, idx) => (
            <Card key={idx}>
              <CardHeader className="pb-3">
                <Skeleton className="h-4 w-44" />
              </CardHeader>
              <CardContent className="space-y-2.5">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3.5 w-2/3" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : datasetsQ.isError ? (
        <Card className="border-destructive/40">
          <CardContent className="flex flex-col items-center justify-center gap-2.5 py-10 text-center">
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
          </CardContent>
        </Card>
      ) : datasets.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-muted/50 text-muted-foreground">
              <Database className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="text-sm font-semibold">No datasets registered yet</h2>
            <p className="mt-1 max-w-md text-xs text-muted-foreground">
              Drop files above, click Upload from This Device, or browse workstation folders to register data with SHA-256 tracking and PHI scanning.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {datasets.map((ds) => {
            const firstProjSlug =
              slug ??
              ds.projects
                .map((lnk) => projectNameById.get(lnk.project_id)?.slug)
                .find(Boolean) ??
              "workspace";
            const isSelected = selectedDs?.id === ds.id;
            const isLinked = ds.storage_mode.toLowerCase().includes("link");
            const phiExpanded = expandedPhiId === ds.id;
            const isConfirmUnregister = confirmUnregisterId === ds.id;
            const pilot = pilotReports[ds.id];

            return (
              <Card
                key={ds.id}
                draggable
                onDragStart={(e) => {
                  setDraggingDatasetId(ds.id);
                  e.dataTransfer.setData("text/plain", ds.id);
                }}
                onDragEnd={() => {
                  setDraggingDatasetId(null);
                  setDragOverProjectId(null);
                }}
                onClick={() => setSelectedDs(ds)}
                className={cn(
                  "cursor-grab transition-colors active:cursor-grabbing hover:border-primary/50",
                  isSelected && "border-primary/60"
                )}
              >
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Database className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                      <CardTitle className="min-w-0 text-sm font-semibold">
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setSelectedDs(ds)}
                          className="block max-w-full truncate rounded-sm py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          {ds.name}
                        </button>
                      </CardTitle>
                    </div>
                    <div
                      className="flex shrink-0 items-center gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Tag>
                        {isLinked ? (
                          <Link2 className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>{ds.storage_mode}</span>
                      </Tag>
                      <select
                        aria-label={`Privacy tier for ${ds.name}`}
                        value={ds.privacy_tier}
                        disabled={patchDsM.isPending}
                        onChange={async (e) => {
                          const next = e.target.value as PrivacyTier;
                          let rationale = "";
                          if (ds.privacy_tier === "restricted-phi" && next !== "restricted-phi") {
                            const answer = await askForText({
                              title: `Downgrade "${ds.name}" to ${next}?`,
                              body: "It is marked restricted-phi now. Your rationale is logged in the audit attestations.",
                              confirmLabel: "Downgrade",
                              danger: true,
                              input: { label: "Brief rationale" },
                            });
                            if (answer === null) return;
                            rationale = answer;
                          }
                          patchDsM.mutate({
                            datasetId: ds.id,
                            payload: { privacy_tier: next, rationale } as Record<string, unknown>,
                          });
                        }}
                        className={cn(
                          "h-6 rounded-full border px-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          TIER_STYLES[ds.privacy_tier] ?? ""
                        )}
                      >
                        <option value="public">open / public</option>
                        <option value="deidentified">deidentified</option>
                        <option value="restricted-phi">restricted-phi</option>
                      </select>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-3 pt-0 text-xs text-muted-foreground">
                  <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                    <span>
                      <strong className="font-medium text-foreground">{ds.file_count}</strong>{" "}
                      files · {formatBytes(ds.size_bytes)}
                    </span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                      SHA-256: {ds.sha256_root.slice(0, 12)}…
                    </code>
                  </div>

                  <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
                    <div className="flex flex-wrap items-center gap-2">
                      {ds.phi_findings.length > 0 && (
                        <button
                          type="button"
                          aria-expanded={phiExpanded}
                          onClick={() => setExpandedPhiId(phiExpanded ? null : ds.id)}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
                            (ds.unreviewed_high_phi_count ?? 0) > 0
                              ? "border-danger-fill/40 bg-danger-fill/10 text-danger hover:bg-danger-fill/20"
                              : "border-success-fill/40 bg-success-fill/10 text-success"
                          )}
                        >
                          <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                          <span>
                            {plural(ds.phi_findings.length, "PHI finding")}
                            {(ds.unreviewed_high_phi_count ?? 0) > 0
                              ? ` · ${ds.unreviewed_high_phi_count} unreviewed high`
                              : " · reviewed"}
                          </span>
                          {phiExpanded ? (
                            <ChevronDown className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => rescanDsM.mutate(ds.id)}
                        className="text-xs text-muted-foreground underline hover:text-foreground"
                      >
                        {ds.phi_findings.length > 0 ? "Re-scan" : "Scan for PHI"}
                      </button>
                    </div>
                      {phiExpanded && ds.phi_findings.length > 0 && (
                        <div className="space-y-2 rounded-md border border-danger-fill/30 bg-danger-fill/5 p-2.5 text-xs">
                          {ds.phi_findings.map((f, idx) => {
                            const fKey = f.finding_hash ?? `${ds.id}-${idx}`;
                            const isUnreviewed = !f.disposition || f.disposition === "unreviewed";
                            const isEditing = Boolean(f.finding_hash && editingPhiHashes[f.finding_hash]);
                            return (
                              <div
                                key={fKey}
                                className="space-y-1 border-b border-border/40 pb-1.5 last:border-b-0 last:pb-0"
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
                                      } className="capitalize"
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
                                          datasetId: ds.id,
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
                                          datasetId: ds.id,
                                          findingHash: f.finding_hash!,
                                          decision: "confirmed_phi",
                                          column: f.column,
                                          escalate: true,
                                        })
                                      }
                                    >
                                      Confirm PHI → Mark Restricted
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
                      )}
                    </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1" onClick={(e) => e.stopPropagation()}>
                    <span className="text-xs text-muted-foreground">Projects:</span>
                    {ds.projects.length === 0 ? (
                      <span className="text-xs italic text-muted-foreground">Unassigned</span>
                    ) : (
                      ds.projects.map((p) => {
                        const pObj = projectNameById.get(p.project_id);
                        return (
                          <RemovableChip
                            key={p.project_id}
                            removeLabel={`Detach from ${pObj?.name ?? p.project_id}`}
                            onRemove={() => detachProjM.mutate({ datasetId: ds.id, projectId: p.project_id })}
                          >
                            {pObj?.name ?? p.project_id.slice(0, 8)}
                          </RemovableChip>
                        );
                      })
                    )}
                    {projects.some((pr) => !ds.projects.some((dp) => dp.project_id === pr.id)) && (
                      <select
                        aria-label={`Share ${ds.name} with another project`}
                        defaultValue=""
                        onChange={(e) => {
                          if (e.target.value) {
                            attachProjM.mutate({ datasetId: ds.id, projectId: e.target.value });
                            e.target.value = "";
                          }
                        }}
                        className="h-6 rounded border border-dashed border-border bg-background px-1.5 text-xs text-muted-foreground"
                      >
                        <option value="">+ Share with project…</option>
                        {projects
                          .filter((pr) => !ds.projects.some((dp) => dp.project_id === pr.id))
                          .map((pr) => (
                            <option key={pr.id} value={pr.id}>
                              {pr.name}
                            </option>
                          ))}
                      </select>
                    )}
                  </div>

                  {pilot && (
                    <div
                      className="space-y-2 rounded-md border border-border bg-muted/25 p-3 text-xs"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">
                          Feasibility Report —{" "}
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
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground tabular-nums">
                        <span>{pilot.sampled_rows} sampled rows</span>
                        <span>{pilot.column_count} cols</span>
                        <span>{pilot.missing_pct}% missing</span>
                        <span>
                          Group ID:{" "}
                          <strong className="text-foreground">
                            {pilot.has_group_id ? "Detected" : "None"}
                          </strong>
                        </span>
                      </div>
                      {pilot.warnings.length > 0 && (
                        <ul className="list-disc space-y-0.5 pl-4 text-warning">
                          {pilot.warnings.map((w, idx) => (
                            <li key={idx}>{w}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {isConfirmUnregister && (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger-fill/40 bg-danger-fill/5 px-3 py-2 text-xs"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span className="text-foreground">
                        Unregister <strong>{ds.name}</strong>? External files stay untouched.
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
                          onClick={() => unregisterM.mutate(ds.id)}
                        >
                          Unregister
                        </Button>
                      </div>
                    </div>
                  )}

                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setSelectedDs(ds)}
                        className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                      >
                        {isSelected ? "Showing preview" : "Preview schema"}
                      </button>
                      <button
                        type="button"
                        disabled={pilotingId === ds.id}
                        onClick={() => pilotM.mutate(ds.id)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                      >
                        <Activity className="h-3 w-3" aria-hidden="true" />
                        {pilotingId === ds.id ? "Checking..." : "Run Pilot Check"}
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <AgentPromptButton
                        prompt={agentPrompts.gradeDataset(firstProjSlug, ds.name)}
                        label="Grade Feasibility via Agent"
                        size="xs"
                      />
                      <button
                        type="button"
                        aria-label={`Unregister ${ds.name}`}
                        title="Unregister dataset"
                        onClick={() =>
                          setConfirmUnregisterId(isConfirmUnregister ? null : ds.id)
                        }
                        className="rounded p-1 text-muted-foreground transition-colors hover:bg-danger-fill/10 hover:text-danger"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Tabular preview card */}
      {selectedDs && (() => {
        const renderSchemaTable = () =>
          selectedDs.schema.columns && selectedDs.schema.columns.length > 0 ? (
            <table className="w-full border-collapse tabular-nums">
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  {selectedDs.schema.columns.map((c) => {
                    const tag = selectedDs.column_tags?.[c] ?? "safe";
                    const nextTag = tag === "safe" ? "quasi-id" : tag === "quasi-id" ? "phi" : "safe";
                    return (
                      <th key={c} className="whitespace-nowrap px-3 py-2 text-left font-medium text-foreground">
                        <div className="flex flex-col gap-1">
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
                                datasetId: selectedDs.id,
                                payload: { column_tags: { [c]: nextTag } } as Record<string, unknown>,
                              });
                            }}
                            className={cn(
                              "w-fit rounded border px-1 py-0 font-mono text-xs uppercase",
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
                {(selectedDs.schema.sample_rows ?? []).map((r, i) => (
                  <tr key={i} className="hover:bg-muted/30">
                    {r.map((cell, j) => (
                      <td key={j} className="whitespace-nowrap px-3 py-1.5 font-mono text-xs text-muted-foreground">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-muted-foreground">
              No tabular CSV preview available ({selectedDs.schema.format || "binary"}).
            </p>
          );

        return (
          <>
            <Card>
              <CardHeader className="flex-row items-center justify-between gap-3 space-y-0 pb-3">
                <CardTitle className="text-sm font-semibold">Preview — {selectedDs.name}</CardTitle>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Expand schema preview fullscreen"
                    title="Expand fullscreen"
                    className="h-7 w-7"
                    onClick={() => setSchemaFullscreen(true)}
                  >
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Close preview"
                    className="h-7 w-7"
                    onClick={() => {
                      setSchemaFullscreen(false);
                      setSelectedDs(null);
                    }}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="overflow-auto text-xs">
                {renderSchemaTable()}
              </CardContent>
            </Card>
            <FullscreenModal
              open={schemaFullscreen}
              title={`Schema & Sample Rows — ${selectedDs.name}`}
              onClose={() => setSchemaFullscreen(false)}
              bodyClassName="ors-scroll overflow-auto p-5 text-xs"
            >
              {renderSchemaTable()}
            </FullscreenModal>
          </>
        );
      })()}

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
            className="focus:outline-none fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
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
                    <label htmlFor="choice-project-select" className="block text-xs font-medium">
                      Target Project
                    </label>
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
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3" role="radiogroup" onKeyDown={moveAndSelect} aria-label="Privacy Tier">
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
                            <span className="text-xs font-semibold text-foreground">
                              {t.label}
                            </span>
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
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" role="radiogroup" onKeyDown={moveAndSelect} aria-label="Storage Mode">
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
                        Isolated copy inside Studio with SHA-256 hash & upload attestation.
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

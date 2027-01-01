import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  ShieldAlert,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { askForText, askToConfirm } from "@/components/ui/ask";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { copyToClipboard } from "@/lib/clipboard";
import { plural } from "@/lib/labels";
import { moveAndSelect } from "@/lib/moveFocus";
import { safeExternalHref } from "@/lib/urls";
import { pushToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { AutoLinkProjectFiles, ProjectFileLink } from "./AutoLinkProjectFiles";
import { formatBytes, studioApi, type DomainPackInfo, type ProjectSummary } from "./studioApi";
import { PortalCopyKitPanel, type PortalKitResponse } from "./submission/PortalCopyKitPanel";

interface JournalSpec {
  id: string;
  name: string;
  short_name: string;
  publisher: string;
  domain_pack?: string;
  is_custom?: boolean;
  formats: string[];
  abstract_max_words: number;
  checklists: string[];
  official_url: string;
}

type SubmissionTab = "readiness" | "portal-kit" | "journals" | "review";

const SUBMISSION_TABS: Array<{ id: SubmissionTab; label: string }> = [
  { id: "readiness", label: "Readiness & Export" },
  { id: "portal-kit", label: "Portal Copy-Paste Kit" },
  { id: "journals", label: "Journal, Templates & Checklists" },
  { id: "review", label: "Peer Review & AI Twin" },
];

function isValidSubmissionTab(val: string | null): val is SubmissionTab {
  return val === "readiness" || val === "portal-kit" || val === "journals" || val === "review";
}

interface AuditorFinding {
  severity?: string;
  kind?: string;
  file?: string;
  line?: number;
  citation_key?: string;
  label?: string;
  source?: string;
  excerpt?: string;
  offset?: number;
  expected?: string | number;
  actual?: string | number;
  reported?: string | number;
  finding_hash?: string;
  detail?: string;
  message?: string;
}

interface SingleAuditorResult {
  passed: boolean;
  checked_count?: number;
  abstract_words?: number;
  abstract_limit?: number;
  findings: AuditorFinding[];
  waived_findings?: AuditorFinding[];
}

interface AuditorResult {
  all_passed: boolean;
  auditors: Record<string, SingleAuditorResult>;
}

interface ChecklistItem {
  id: string;
  label: string;
  checked: boolean;
  note?: string;
}

interface ChecklistSpec {
  id: string;
  title: string;
  items: ChecklistItem[];
  completed_count: number;
  total_count: number;
}

interface ChecklistsResponse {
  checklists: ChecklistSpec[];
  completed_count: number;
  total_count: number;
  target_journal_id: string | null;
  reporting_standard: string | null;
}

interface SubmissionBundleItem {
  filename: string;
  rel_path: string;
  size_bytes: number;
  modified_at: string;
  download_url: string;
}

const AUDITOR_LABELS: Record<string, string> = {
  citation_verifier: "Citation Verifier",
  numeric_diff: "Numeric Diff",
  integrity_auditor: "Integrity Auditor",
  phi_scanner: "PHI Scanner",
  style_lint: "Style Lint",
  dual_consistency: "Dual Consistency",
};

function normalizeStandardId(std: string | null | undefined): string {
  if (!std) return "";
  return std.toLowerCase().replace(/\+/g, "_plus_").replace(/[-\s]+/g, "_");
}

function formatShortTimestamp(iso: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function SubmissionPage() {
  const { slug } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();

  const rawTab = searchParams.get("tab");
  const activeTab: SubmissionTab = isValidSubmissionTab(rawTab) ? rawTab : "readiness";

  const setActiveTab = (next: SubmissionTab) => {
    const sp = new URLSearchParams(searchParams);
    if (next === "readiness") sp.delete("tab");
    else sp.set("tab", next);
    setSearchParams(sp, { replace: true });
  };

  const [auditRes, setAuditRes] = useState<AuditorResult | null>(null);
  const [expandedAuditor, setExpandedAuditor] = useState<string | null>(null);
  const [journalSearch, setJournalSearch] = useState("");
  const [latestExport, setLatestExport] = useState<{
    rel_path: string;
    included_files: number;
    download_url: string;
  } | null>(null);
  const [tplJournal, setTplJournal] = useState("");
  const [tplUrl, setTplUrl] = useState("");
  const [activeChecklistId, setActiveChecklistId] = useState<string>("");
  const [showAllChecklists, setShowAllChecklists] = useState(false);
  const [expandedPacketId, setExpandedPacketId] = useState<string | null>(null);
  const [showPersonasByPacket, setShowPersonasByPacket] = useState<Record<string, boolean>>({});
  const [openChecklistNoteIds, setOpenChecklistNoteIds] = useState<Record<string, boolean>>({});
  const [showAiTwin, setShowAiTwin] = useState(false);
  const [templateDragId, setTemplateDragId] = useState<string | null>(null);
  const [uploadingTemplateId, setUploadingTemplateId] = useState<string | null>(null);

  const [includeAiPub, setIncludeAiPub] = useState(true);
  const [includeReproCode, setIncludeReproCode] = useState(false);
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);
  const [showCustomJournal, setShowCustomJournal] = useState(false);
  const [showAllSubjects, setShowAllSubjects] = useState(false);
  const [includeInactiveSubjects, setIncludeInactiveSubjects] = useState(false);
  const [cjName, setCjName] = useState("");
  const [cjPub, setCjPub] = useState("");
  const [cjAbsMax, setCjAbsMax] = useState("250");
  const [cjUrl, setCjUrl] = useState("");

  useEffect(() => {
    setAuditRes(null);
    setExpandedAuditor(null);
    setJournalSearch("");
    setLatestExport(null);
    setTplJournal("");
    setTplUrl("");
    setActiveChecklistId("");
    setExpandedPacketId(null);
    setShowPersonasByPacket({});
    setTemplateDragId(null);
    setUploadingTemplateId(null);
    setVerifyResult(null);
    setShowCustomJournal(false);
    setCjName("");
    setCjPub("");
    setCjAbsMax("250");
    setCjUrl("");
  }, [slug]);

  const lastAuditQ = useQuery({
    queryKey: ["studio", "last-audit", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{
        has_audit: boolean;
        ran_at: string | null;
        all_passed: boolean;
        auditors: Record<string, SingleAuditorResult>;
      }>(`/projects/${encodeURIComponent(slug ?? "")}/auditors/last`),
  });

  const portalKitSummaryQ = useQuery({
    queryKey: ["studio", "portal-kit", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<PortalKitResponse>(
        `/projects/${encodeURIComponent(slug ?? "")}/submission/portal-kit`
      ),
  });

  const aiTwinQ = useQuery({
    queryKey: ["studio", "ai-twin", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{
        manifest: Record<string, unknown>;
        manifest_chars: number;
        manifest_tokens_est: number;
        budget_chars: number;
        claims_count: number;
        repro_recipe: { step_count: number; steps: Array<{ id: string; kind: string; freshness?: string; script_path?: string }> };
        signing_key_fingerprint: string;
      }>(`/projects/${slug}/ai-twin`),
  });

  const rebuildTwinM = useMutation({
    mutationFn: () => studioApi.post(`/projects/${slug}/ai-twin/rebuild`, {}),
    onSuccess: () => {
      pushToast("Rebuilt .ors/ AI Twin state graph");
      void qc.invalidateQueries({ queryKey: ["studio", "ai-twin", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const [buildFeedback, setBuildFeedback] = useState<{
    kind: "pdf" | "docx";
    ok: boolean;
    rel_path?: string;
    log_excerpt?: string;
  } | null>(null);
  const [bundleGateErr, setBundleGateErr] = useState<string | null>(null);

  const verifyBundleM = useMutation({
    mutationFn: (relPath?: string) =>
      studioApi.post<Record<string, unknown>>(
        `/projects/${slug}/ai-twin/verify-bundle`,
        relPath ? { rel_path: relPath } : {}
      ),
    onSuccess: (d) => {
      setVerifyResult(d);
      pushToast(d.ok ? "Bundle SHA-256 & Ed25519 signature verified!" : "Bundle verification failed", d.ok ? "default" : "destructive");
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const waiveFindingM = useMutation({
    mutationFn: ({ auditorName, findingHash, rationale }: { auditorName: string; findingHash: string; rationale: string }) =>
      studioApi.post(`/projects/${slug}/auditors/waivers`, { auditor_name: auditorName, finding_hash: findingHash, rationale }),
    onSuccess: () => {
      pushToast("Waiver recorded — re-running auditors");
      auditM.mutate();
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const compilePdfM = useMutation({
    mutationFn: () =>
      studioApi.post<{ ok: boolean; pdf_rel_path?: string; warnings?: string[]; log_excerpt?: string }>(
        `/projects/${slug}/manuscript/compile-pdf`,
        { tex_rel_path: "manuscript/main.tex" }
      ),
    onSuccess: (d) => {
      setBuildFeedback({ kind: "pdf", ok: d.ok, rel_path: d.pdf_rel_path, log_excerpt: d.log_excerpt });
      pushToast(d.ok ? `Compiled ${d.pdf_rel_path}` : "LaTeX build failed — check log below", d.ok ? "default" : "destructive");
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const exportDocxM = useMutation({
    mutationFn: () =>
      studioApi.post<{ ok: boolean; docx_rel_path?: string; log_excerpt?: string }>(
        `/projects/${slug}/manuscript/export-docx`,
        { source_rel_path: "manuscript/main.tex" }
      ),
    onSuccess: (d) => {
      setBuildFeedback({ kind: "docx", ok: d.ok, rel_path: d.docx_rel_path, log_excerpt: d.log_excerpt });
      pushToast(d.ok ? `Exported ${d.docx_rel_path}` : "DOCX export failed", d.ok ? "default" : "destructive");
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const deleteJournalM = useMutation({
    mutationFn: (id: string) => studioApi.del(`/journals/${encodeURIComponent(id)}`),
    onSuccess: () => {
      pushToast("Deleted custom journal");
      void qc.invalidateQueries({ queryKey: ["studio", "journals"] });
      void qc.invalidateQueries({ queryKey: ["studio", "portal-kit", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "checklists", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const addCustomJournalM = useMutation({
    mutationFn: () =>
      studioApi.post("/journals", {
        name: cjName.trim(),
        publisher: cjPub.trim(),
        abstract_max_words: Number(cjAbsMax) || 250,
        author_guidelines_url: cjUrl.trim(),
      }),
    onSuccess: () => {
      setShowCustomJournal(false);
      setCjName("");
      setCjPub("");
      setCjUrl("");
      pushToast("Custom journal saved");
      void qc.invalidateQueries({ queryKey: ["studio", "journals"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const deleteTemplateM = useMutation({
    mutationFn: (id: string) => studioApi.del(`/projects/${slug}/templates/${id}`),
    onSuccess: () => {
      pushToast("Removed template request");
      void qc.invalidateQueries({ queryKey: ["studio", "templates", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const projectDetailQ = useQuery({
    queryKey: ["studio", "project", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<{ project: ProjectSummary }>(`/projects/${slug}`),
  });

  const domainPacksQ = useQuery({
    queryKey: ["studio", "domain-packs"],
    queryFn: () => studioApi.get<{ domain_packs: DomainPackInfo[] }>("/domain-packs"),
  });

  const projectDomainPack = projectDetailQ.data?.project?.domain_pack ?? "general";
  const projectSecondaryPacks = useMemo(
    () => projectDetailQ.data?.project?.secondary_domain_packs ?? [],
    [projectDetailQ.data?.project?.secondary_domain_packs]
  );
  const effectiveJournalDomain = showAllSubjects
    ? "all"
    : [projectDomainPack, ...projectSecondaryPacks].filter(Boolean).join(",") || "all";

  const packShortLabels = useMemo(() => {
    const m = new Map<string, string>();
    for (const dp of domainPacksQ.data?.domain_packs ?? []) {
      m.set(dp.id, dp.short_label || dp.label);
    }
    return m;
  }, [domainPacksQ.data?.domain_packs]);

  const journalsQ = useQuery({
    queryKey: ["studio", "journals", effectiveJournalDomain, showAllSubjects, includeInactiveSubjects],
    queryFn: () =>
      studioApi.get<{ journals: JournalSpec[] }>(
        `/journals?domain_pack=${encodeURIComponent(effectiveJournalDomain)}${
          showAllSubjects && !includeInactiveSubjects ? "&only_enabled=true" : ""
        }`
      ),
  });

  const checklistsQ = useQuery({
    queryKey: ["studio", "checklists", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<ChecklistsResponse>(`/projects/${slug}/checklists`),
  });

  const bundlesQ = useQuery({
    queryKey: ["studio", "bundles", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{ bundles: SubmissionBundleItem[] }>(`/projects/${slug}/submission/bundles`),
  });

  const templatesQ = useQuery({
    queryKey: ["studio", "templates", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{
        templates: Array<{
          id: string;
          journal_name: string;
          official_url: string;
          status: string;
        }>;
      }>(`/projects/${slug}/templates`),
  });

  const reviewsQ = useQuery({
    queryKey: ["studio", "reviews", slug],
    enabled: Boolean(slug),
    queryFn: () =>
      studioApi.get<{
        packets: Array<{
          id: string;
          round_num: number;
          status?: string;
          created_at?: string;
          roles: Array<{ role?: string; title: string; focus?: string; prompt: string }>;
          reports: Array<{
            id: string;
            reviewer_role: string;
            verdict: string;
            summary?: string;
            findings?: Array<{
              severity?: string;
              section?: string;
              finding?: string;
              issue?: string;
              detail?: string;
              recommendation?: string;
            }>;
          }>;
        }>;
      }>(`/projects/${slug}/reviews`),
  });

  const selectJournalM = useMutation({
    mutationFn: (j: JournalSpec) =>
      studioApi.post(`/projects/${slug}/journal`, {
        journal_id: j.id,
        reporting_standard: j.checklists[0] ?? null,
      }),
    onSuccess: (_, j) => {
      pushToast(`Selected target journal: ${j.short_name}`);
      void qc.invalidateQueries({ queryKey: ["studio", "checklists", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "portal-kit", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const toggleChecklistM = useMutation({
    mutationFn: ({
      checklistId,
      itemId,
      checked,
    }: {
      checklistId: string;
      itemId: string;
      checked: boolean;
    }) =>
      studioApi.patch(`/projects/${slug}/checklists/${checklistId}/${itemId}`, { checked }),
    onMutate: async ({ checklistId, itemId, checked }) => {
      await qc.cancelQueries({ queryKey: ["studio", "checklists", slug] });
      const prev = qc.getQueryData<ChecklistsResponse>(["studio", "checklists", slug]);
      if (prev) {
        const nextChecklists = prev.checklists.map((cl) => {
          if (cl.id !== checklistId) return cl;
          const nextItems = cl.items.map((it) => (it.id === itemId ? { ...it, checked } : it));
          return {
            ...cl,
            items: nextItems,
            completed_count: nextItems.filter((it) => it.checked).length,
          };
        });
        qc.setQueryData<ChecklistsResponse>(["studio", "checklists", slug], {
          ...prev,
          checklists: nextChecklists,
          completed_count: nextChecklists.reduce((acc, c) => acc + c.completed_count, 0),
        });
      }
      return { prev };
    },
    onError: (e: Error, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(["studio", "checklists", slug], ctx.prev);
      pushToast(e.message, "destructive");
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["studio", "checklists", slug] });
    },
  });

  const updateChecklistNoteM = useMutation({
    mutationFn: ({
      checklistId,
      itemId,
      note,
    }: {
      checklistId: string;
      itemId: string;
      note: string;
    }) =>
      studioApi.patch(`/projects/${encodeURIComponent(slug ?? "")}/checklists/${checklistId}/${itemId}`, {
        note,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["studio", "checklists", slug] });
    },
    onError: (e: Error) => {
      pushToast(`Failed to save checklist note: ${e.message}`, "destructive");
    },
  });

  const auditM = useMutation({
    mutationFn: () => studioApi.post<AuditorResult>(`/projects/${slug}/auditors/run`),
    onSuccess: (d) => {
      setAuditRes(d);
      void qc.invalidateQueries({ queryKey: ["studio", "last-audit", slug] });
      const firstFailing = Object.entries(d.auditors).find(([, v]) => !v.passed)?.[0];
      if (firstFailing) setExpandedAuditor(firstFailing);
      pushToast(
        d.all_passed ? "All 6 auditors passed!" : "Auditor blockers detected",
        d.all_passed ? "default" : "destructive"
      );
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const packetM = useMutation({
    mutationFn: () => studioApi.post(`/projects/${slug}/reviews`),
    onSuccess: () => {
      pushToast("Generated 3-reviewer read-only packet");
      void qc.invalidateQueries({ queryKey: ["studio", "reviews", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const bundleM = useMutation({
    mutationFn: () =>
      studioApi.post<{ rel_path: string; included_files: number; download_url: string }>(
        `/projects/${slug}/export-bundle`,
        {
          include_ai_publication: includeAiPub,
          include_reproducibility_code: includeReproCode,
        }
      ),
    onSuccess: (d) => {
      setBundleGateErr(null);
      setLatestExport(d);
      pushToast(`Exported ${d.rel_path} (${d.included_files} files)`);
      void qc.invalidateQueries({ queryKey: ["studio", "bundles", slug] });
      const a = document.createElement("a");
      a.href = d.download_url;
      a.download = "";
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
    onError: (e: Error) => {
      if (/GATE_REQUIRED|gate/i.test(e.message)) {
        setBundleGateErr(e.message);
      }
      pushToast(e.message, "destructive");
    },
  });

  const queueTplM = useMutation({
    mutationFn: () =>
      studioApi.post(`/projects/${slug}/templates`, {
        journal_id: tplJournal.toLowerCase().replace(/\s+/g, "_"),
        journal_name: tplJournal,
        official_url: tplUrl,
      }),
    onSuccess: () => {
      setTplJournal("");
      setTplUrl("");
      void qc.invalidateQueries({ queryKey: ["studio", "templates", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const uploadMultipleTemplateFiles = async (id: string, files: File[]) => {
    if (files.length === 0 || uploadingTemplateId) return;
    setUploadingTemplateId(id);
    let okCount = 0;
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.append("file", file);
        try {
          await studioApi.post(`/projects/${slug}/templates/${id}/upload`, fd);
          okCount += 1;
        } catch (e) {
          pushToast(`Upload failed (${file.name}): ${(e as Error).message}`, "destructive");
        }
      }
      if (okCount > 0) {
        pushToast(
          files.length === 1
            ? "Template uploaded into manuscript/template/"
            : `Uploaded ${okCount}/${plural(files.length, "template file")} into manuscript/template/`
        );
        await qc.invalidateQueries({ queryKey: ["studio", "templates", slug] });
        await qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      }
    } finally {
      setUploadingTemplateId(null);
    }
  };

  const effectiveAudit: AuditorResult | null = useMemo(() => {
    if (auditRes) return auditRes;
    if (lastAuditQ.data?.has_audit && Object.keys(lastAuditQ.data.auditors).length > 0) {
      return {
        all_passed: lastAuditQ.data.all_passed,
        auditors: lastAuditQ.data.auditors,
      };
    }
    return null;
  }, [auditRes, lastAuditQ.data]);

  const journals = useMemo(() => journalsQ.data?.journals ?? [], [journalsQ.data?.journals]);
  const filteredJournals = useMemo(() => {
    const q = journalSearch.trim().toLowerCase();
    if (!q) return journals;
    return journals.filter(
      (j) =>
        (j.name ?? "").toLowerCase().includes(q) ||
        (j.short_name ?? "").toLowerCase().includes(q) ||
        (j.publisher ?? "").toLowerCase().includes(q) ||
        (j.checklists ?? []).some((c) => c.toLowerCase().includes(q))
    );
  }, [journals, journalSearch]);

  const selectedJournalObj = useMemo(
    () => journals.find((j) => j.id === (checklistsQ.data?.target_journal_id ?? null)) ?? null,
    [journals, checklistsQ.data?.target_journal_id]
  );

  const checklists = useMemo(
    () => checklistsQ.data?.checklists ?? [],
    [checklistsQ.data?.checklists]
  );
  const bundles = bundlesQ.data?.bundles ?? [];
  const templates = templatesQ.data?.templates ?? [];
  const packets = reviewsQ.data?.packets ?? [];
  const targetJournalId = checklistsQ.data?.target_journal_id ?? null;
  const reportingStandard = checklistsQ.data?.reporting_standard ?? null;
  const recommendedId = normalizeStandardId(reportingStandard);

  const effectiveActiveChecklistId = useMemo(() => {
    if (activeChecklistId && checklists.some((c) => c.id === activeChecklistId)) {
      return activeChecklistId;
    }
    if (recommendedId && checklists.some((c) => c.id === recommendedId)) {
      return recommendedId;
    }
    return checklists[0]?.id ?? "";
  }, [activeChecklistId, checklists, recommendedId]);

  const visibleChecklists = showAllChecklists
    ? checklists
    : checklists.filter((c) => c.id === effectiveActiveChecklistId);

  const expandedAuditEntry =
    effectiveAudit && expandedAuditor && effectiveAudit.auditors[expandedAuditor]
      ? { name: expandedAuditor, data: effectiveAudit.auditors[expandedAuditor] }
      : null;

  const auditPassedCount = effectiveAudit
    ? Object.values(effectiveAudit.auditors).filter((v) => v.passed).length
    : 0;
  const auditTotalCount = effectiveAudit ? Object.keys(effectiveAudit.auditors).length : 6;

  return (
    <div className="space-y-4">
      {(projectDetailQ.isError ||
        journalsQ.isError ||
        checklistsQ.isError ||
        bundlesQ.isError ||
        lastAuditQ.isError) && (
        <QueryErrorState
          compact
          title="Some submission data could not be loaded"
          error={
            projectDetailQ.error ??
            journalsQ.error ??
            checklistsQ.error ??
            bundlesQ.error ??
            lastAuditQ.error
          }
          onRetry={() => {
            if (projectDetailQ.isError) void projectDetailQ.refetch();
            if (journalsQ.isError) void journalsQ.refetch();
            if (checklistsQ.isError) void checklistsQ.refetch();
            if (bundlesQ.isError) void bundlesQ.refetch();
            if (lastAuditQ.isError) void lastAuditQ.refetch();
          }}
        />
      )}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              Journal & Submission Readiness
            </h1>
            <InfoTooltip
              title="Deterministic Pre-Submission Auditors"
              content="Before export, 6 non-LLM Python auditors deterministically verify citations against SQLite papers/DOIs, diff reported numbers with Decimal math, check integrity, scan for PHI/secrets, run journal-aware style lint, and validate Human <-> AI dual-format consistency."
            />
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Multi-domain journal &amp; venue starter packs, persisted reporting checklists, expandable deterministic auditors, and direct ZIP downloads.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <AgentPromptButton
            prompt={agentPrompts.runAuditors(slug ?? "")}
            label="Ask Agent to Audit"
            testId="ask-agent-run-auditors"
          />
          <Button
            variant="outline"
            size="sm"
            disabled={compilePdfM.isPending}
            onClick={() => compilePdfM.mutate()}
          >
            {compilePdfM.isPending ? "Compiling..." : "Build PDF"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={exportDocxM.isPending}
            onClick={() => exportDocxM.mutate()}
          >
            {exportDocxM.isPending ? "Exporting..." : "Export DOCX"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={auditM.isPending}
            onClick={() => auditM.mutate()}
          >
            {auditM.isPending ? "Running..." : "Run 6 Auditors"}
          </Button>
          <Button size="sm" disabled={bundleM.isPending} onClick={() => bundleM.mutate()}>
            <Download className="h-3.5 w-3.5" />
            {bundleM.isPending ? "Exporting..." : "Export Bundle"}
          </Button>
          {latestExport && (
            <a
              href={latestExport.download_url}
              download
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-success-fill/40 bg-success-fill/10 px-2.5 text-xs font-medium text-success hover:bg-success-fill/20"
            >
              <FileArchive className="h-3.5 w-3.5" aria-hidden="true" />
              Download Latest ZIP
            </a>
          )}
        </div>
      </div>

      {/* Compact Readiness Strip */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setActiveTab("readiness")}
          className="rounded-lg border border-border bg-card px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40"
        >
          <div className="text-xs text-muted-foreground">Deterministic Auditors</div>
          <div className="mt-0.5 flex items-center justify-between gap-2 font-semibold text-foreground tabular-nums">
            <span>
              {effectiveAudit ? `${auditPassedCount}/${auditTotalCount} passed` : "Not run yet"}
            </span>
            {effectiveAudit && (
              <Status tone={effectiveAudit.all_passed ? "success" : "danger"}>
                {effectiveAudit.all_passed ? "Ready" : "Issues"}
              </Status>
            )}
          </div>
          {lastAuditQ.data?.ran_at && !auditRes && (
            <div className="text-[11px] text-muted-foreground">
              Last run {formatShortTimestamp(lastAuditQ.data.ran_at)}
            </div>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("journals")}
          className="rounded-lg border border-border bg-card px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40"
        >
          <div className="text-xs text-muted-foreground">Target Journal</div>
          <div className="mt-0.5 truncate font-semibold text-foreground">
            {portalKitSummaryQ.data?.target_journal?.short_name ??
              selectedJournalObj?.short_name ??
              "Not selected"}
          </div>
          <div className="text-[11px] text-muted-foreground tabular-nums">
            {(portalKitSummaryQ.data?.target_journal?.abstract_max_words ??
              selectedJournalObj?.abstract_max_words)
              ? `≤${portalKitSummaryQ.data?.target_journal?.abstract_max_words ?? selectedJournalObj?.abstract_max_words}w abstract`
              : "Pick a venue"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("journals")}
          className="rounded-lg border border-border bg-card px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40"
        >
          <div className="text-xs text-muted-foreground">Reporting Checklists</div>
          <div className="mt-0.5 font-semibold text-foreground tabular-nums">
            {checklistsQ.data
              ? `${checklistsQ.data.completed_count}/${checklistsQ.data.total_count} checked`
              : "—"}
          </div>
          <div className="text-[11px] text-muted-foreground">
            {reportingStandard ? `Rec: ${reportingStandard}` : `${checklists.length} standards`}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("portal-kit")}
          className="rounded-lg border border-border bg-card px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40"
        >
          <div className="text-xs text-muted-foreground">Portal Copy-Paste Kit</div>
          <div className="mt-0.5 flex items-center justify-between gap-2 font-semibold text-foreground tabular-nums">
            <span>
              {portalKitSummaryQ.data
                ? `${portalKitSummaryQ.data.populated_count}/${portalKitSummaryQ.data.total_fields_count} ready`
                : "—"}
            </span>
            <span className="text-xs font-medium text-primary">Open →</span>
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            {portalKitSummaryQ.data?.manuscript_source ?? "Plain · Rich · LaTeX"}
          </div>
        </button>
      </div>

      {/* 4 URL-Synced Arrow-Key Tabs */}
      <div
        role="tablist"
        aria-label="Submission readiness sections"
        onKeyDown={moveAndSelect}
        className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted p-0.5 text-xs w-fit"
      >
        {SUBMISSION_TABS.map((t) => {
          const isSelected = activeTab === t.id;
          return (
            <button
              key={t.id}
              id={`submission-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`submission-panel-${t.id}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setActiveTab(t.id)}
              className={cn(
                "rounded-md px-3 py-1.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isSelected
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {activeTab === "readiness" && (
        <div
          id="submission-panel-readiness"
          role="tabpanel"
          aria-labelledby="submission-tab-readiness"
          className="space-y-4"
        >
      {buildFeedback && (
        <div
          role={buildFeedback.ok ? "status" : "alert"}
          className={cn(
            "space-y-2 rounded-lg border px-4 py-3 text-xs",
            buildFeedback.ok
              ? "border-success-fill/40 bg-success-fill/10 text-foreground"
              : "border-danger-fill/40 bg-danger-fill/10 text-foreground"
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {buildFeedback.ok
                ? `${buildFeedback.kind.toUpperCase()} built: ${buildFeedback.rel_path ?? ""}`
                : `${buildFeedback.kind.toUpperCase()} build failed`}
            </span>
            <div className="flex items-center gap-3">
              {buildFeedback.ok && buildFeedback.rel_path && (
                <Link
                  to={`/projects/${encodeURIComponent(slug ?? "")}/files?path=${encodeURIComponent(buildFeedback.rel_path)}`}
                  className="font-medium text-primary underline hover:no-underline"
                >
                  Open {buildFeedback.rel_path.split("/").pop()}
                </Link>
              )}
              <button
                type="button"
                onClick={() => setBuildFeedback(null)}
                className="text-muted-foreground hover:text-foreground"
              >
                Dismiss
              </button>
            </div>
          </div>
          {!buildFeedback.ok && buildFeedback.log_excerpt && (
            <pre className="max-h-48 overflow-auto rounded bg-background/80 p-2 font-mono text-xs text-danger whitespace-pre-wrap">
              <AutoLinkProjectFiles slug={slug} text={buildFeedback.log_excerpt} />
            </pre>
          )}
        </div>
      )}

      {bundleGateErr && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-fill/40 bg-warning-fill/10 px-4 py-2.5 text-xs text-foreground"
        >
          <span>
            <AutoLinkProjectFiles slug={slug} text={bundleGateErr} />
          </span>
          <div className="flex items-center gap-3">
            <Link
              to={`/projects/${encodeURIComponent(slug ?? "")}/pipeline`}
              className="font-medium text-primary underline hover:no-underline"
            >
              Open Pipeline &amp; Gates
            </Link>
            <button
              type="button"
              onClick={() => setBundleGateErr(null)}
              className="text-muted-foreground hover:text-foreground"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Deterministic Auditor Results (Expandable Inline Findings) */}
      {effectiveAudit ? (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
            {Object.entries(effectiveAudit.auditors).map(([name, res]) => {
              const isOpen = expandedAuditor === name;
              const metric =
                typeof res.checked_count === "number"
                  ? `${res.checked_count} checked`
                  : typeof res.abstract_words === "number"
                    ? `${res.abstract_words}w abstract`
                    : plural(res.findings.length, "finding");
              return (
                <button
                  key={name}
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setExpandedAuditor((cur) => (cur === name ? null : name))}
                  className={cn(
                    "rounded-lg border bg-card p-3.5 text-left text-xs transition-colors hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    res.passed ? "border-success-fill/40" : "border-danger-fill/40",
                    isOpen && "ring-2 ring-primary/40"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-foreground">
                        {AUDITOR_LABELS[name] ?? name}
                      </div>
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        {name}
                      </div>
                    </div>
                    {res.passed ? (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <ShieldAlert
                        className="mt-0.5 h-4 w-4 shrink-0 text-danger"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                    <span>
                      {plural(res.findings.length, "finding")}
                      {metric !== plural(res.findings.length, "finding") ? ` · ${metric}` : ""}
                    </span>
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {expandedAuditEntry && (
            <Card className="border-border bg-card">
              <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
                <CardTitle className="text-sm font-semibold">
                  {AUDITOR_LABELS[expandedAuditEntry.name] ?? expandedAuditEntry.name} — Detailed Findings
                </CardTitle>
                <Status tone={expandedAuditEntry.data.passed ? "success" : "danger"}>
                  {expandedAuditEntry.data.passed ? "passed" : "issues found"}
                </Status>
              </CardHeader>
              <CardContent className="pt-0 text-xs">
                {expandedAuditEntry.data.findings.length === 0 ? (
                  <p className="rounded-md border border-success-fill/30 bg-success-fill/10 px-3 py-2 text-success">
                    No issues reported by {expandedAuditEntry.name}
                    {typeof expandedAuditEntry.data.checked_count === "number"
                      ? ` (${plural(expandedAuditEntry.data.checked_count, "item")} verified).`
                      : typeof expandedAuditEntry.data.abstract_words === "number"
                        ? ` (abstract length: ${expandedAuditEntry.data.abstract_words} words).`
                        : "."}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {expandedAuditEntry.data.findings.map((f, idx) => (
                      <div
                        key={idx}
                        className="rounded-md border border-border bg-background p-2.5"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          {f.severity && (
                            <Status
                              tone={
                                f.severity === "high" || f.severity === "error"
                                  ? "danger"
                                  : "warning"
                              } className="capitalize"
                            >
                              {f.severity}
                            </Status>
                          )}
                          {f.kind && (
                            <span className="font-mono text-xs font-medium text-foreground">
                              {f.kind}
                            </span>
                          )}
                          {f.citation_key && (
                            <Tag className="font-mono">
                              {f.citation_key}
                            </Tag>
                          )}
                          {(f.file || f.line !== undefined) && (
                            f.file ? (
                              <Link
                                to={`/projects/${encodeURIComponent(slug ?? "")}/files?path=${encodeURIComponent(f.file)}${f.line !== undefined && f.line > 0 ? `&line=${encodeURIComponent(String(f.line))}` : ""}`}
                                className="font-mono text-xs text-primary underline hover:no-underline tabular-nums"
                              >
                                {f.file}
                                {f.line !== undefined ? `:${f.line}` : ""}
                              </Link>
                            ) : (
                              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                                :{f.line}
                              </span>
                            )
                          )}
                        </div>
                        {(f.expected !== undefined || f.actual !== undefined || f.reported !== undefined) && (
                          <div className="mt-1 font-mono text-xs text-muted-foreground">
                            expected: <span className="text-foreground">{String(f.expected ?? "—")}</span> · reported:{" "}
                            <span className="text-danger">{String(f.reported ?? f.actual ?? "—")}</span>
                          </div>
                        )}
                        {(f.excerpt || f.source || f.label) && (
                          <div className="mt-1 font-mono text-xs text-muted-foreground">
                            {f.label ? `${f.label} · ` : ""}
                            {f.source ? (
                              <>
                                source:{" "}
                                <AutoLinkProjectFiles slug={slug} text={f.source} />
                                {" · "}
                              </>
                            ) : null}
                            {f.excerpt ? (
                              <>
                                excerpt:{" "}
                                <AutoLinkProjectFiles slug={slug} text={f.excerpt} />
                              </>
                            ) : null}
                            {f.offset !== undefined ? ` @${f.offset}` : ""}
                          </div>
                        )}
                        {(f.detail || f.message) && (
                          <p className="mt-1 text-muted-foreground">
                            <AutoLinkProjectFiles slug={slug} text={f.detail || f.message} />
                          </p>
                        )}
                        {f.finding_hash && expandedAuditEntry.name !== "phi_scanner" && (
                          <div className="mt-1.5">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-xs"
                              onClick={() => {
                                void askForText({
                                  title: "Dismiss this finding?",
                                  body: f.detail || f.message,
                                  confirmLabel: "Dismiss finding",
                                  input: { label: "One-line rationale", required: true },
                                }).then((rationale) => {
                                  if (!rationale) return;
                                  waiveFindingM.mutate({
                                    auditorName: expandedAuditEntry.name,
                                    findingHash: f.finding_hash!,
                                    rationale,
                                  });
                                });
                              }}
                            >
                              Dismiss with Rationale
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {expandedAuditEntry.data.waived_findings && expandedAuditEntry.data.waived_findings.length > 0 && (
                  <div className="mt-3 space-y-1.5 border-t border-border/60 pt-3">
                    <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Waived / Dismissed Findings ({expandedAuditEntry.data.waived_findings.length})
                    </div>
                    {expandedAuditEntry.data.waived_findings.map((wf, wIdx) => (
                      <div
                        key={`waived-${wIdx}`}
                        className="rounded-md border border-border/70 bg-muted/30 p-2 text-xs text-muted-foreground"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Tag>
                            waived
                          </Tag>
                          {wf.kind && <span className="font-mono">{wf.kind}</span>}
                          {(wf.file || wf.line !== undefined) && (
                            wf.file ? (
                              <ProjectFileLink
                                slug={slug}
                                path={wf.file}
                                line={wf.line}
                                label={`${wf.file}${wf.line !== undefined ? `:${wf.line}` : ""}`}
                                className="tabular-nums"
                              />
                            ) : (
                              <span className="font-mono tabular-nums">:{wf.line}</span>
                            )
                          )}
                        </div>
                        {(wf.detail || wf.message) && (
                          <p className="mt-1">
                            <AutoLinkProjectFiles slug={slug} text={wf.detail || wf.message} />
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      ) : (
        <Card className="border-dashed">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-5 text-xs">
            <div className="space-y-0.5">
              <p className="font-medium text-foreground">No deterministic audit run recorded yet</p>
              <p className="text-muted-foreground">
                Run all 6 non-LLM Python auditors to verify citations, numbers, integrity, PHI/secrets, style limits, and dual-format consistency.
              </p>
            </div>
            <Button size="sm" disabled={auditM.isPending} onClick={() => auditM.mutate()}>
              {auditM.isPending ? "Running..." : "Run 6 Auditors"}
            </Button>
          </CardContent>
        </Card>
      )}

          {/* Exported Submission Bundles */}
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
              <div className="flex items-center gap-2">
                <FileArchive className="h-4 w-4 text-primary" aria-hidden="true" />
                <CardTitle className="text-base">Exported Submission Bundles</CardTitle>
              </div>
              <Tag className="tabular-nums">
                {bundles.length}
              </Tag>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-4 rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={includeAiPub} onChange={(e) => setIncludeAiPub(e.target.checked)} />
                  Include AI Publication (RO-Crate + Croissant + JSON-LD + CITATION.cff + Ed25519)
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={includeReproCode} onChange={(e) => setIncludeReproCode(e.target.checked)} />
                  Include non-PHI reproducibility code (src/, protocol/, results/)
                </label>
              </div>
              {bundlesQ.isPending ? (
                <Skeleton className="h-12 w-full" />
              ) : bundles.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  No submission ZIP bundles exported yet. Click <strong>Export Bundle</strong> above to package your manuscript, figures, cover letter, and provenance manifest.
                </p>
              ) : (
                bundles.slice(0, 8).map((b) => (
                  <div
                    key={b.rel_path}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-xs font-medium text-foreground" title={b.filename}>
                        <ProjectFileLink
                          slug={slug}
                          path={b.rel_path}
                          label={b.filename}
                          forceExists
                        />
                      </div>
                      <div className="text-xs text-muted-foreground tabular-nums">
                        {formatBytes(b.size_bytes)} · {formatShortTimestamp(b.modified_at)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        disabled={verifyBundleM.isPending}
                        onClick={() => verifyBundleM.mutate(b.rel_path)}
                      >
                        Verify
                      </Button>
                      <a
                        href={b.download_url}
                        download
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium transition-colors hover:bg-accent"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        Download ZIP
                      </a>
                    </div>
                  </div>
                ))
              )}
              {verifyResult && (
                <div className="rounded border border-border bg-muted/30 p-2 font-mono text-xs">
                  Bundle verify (
                  <AutoLinkProjectFiles slug={slug} text={String(verifyResult.bundle)} />
                  ):{" "}
                  <strong className={verifyResult.ok ? "text-success" : "text-danger"}>
                    {verifyResult.ok ? "VERIFIED" : "FAILED"}
                  </strong>{" "}
                  · checked={String(verifyResult.checked_files)} · sig={String(verifyResult.signature_verified ?? "unsigned")}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {activeTab === "portal-kit" && (
        <div
          id="submission-panel-portal-kit"
          role="tabpanel"
          aria-labelledby="submission-tab-portal-kit"
        >
          <PortalCopyKitPanel slug={slug ?? ""} />
        </div>
      )}

      {activeTab === "journals" && (
        <div
          id="submission-panel-journals"
          role="tabpanel"
          aria-labelledby="submission-tab-journals"
          className="space-y-4"
        >
      {/* Target Journals + Template Queue */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">
                Target Journal &amp; Venue Pack ({filteredJournals.length})
              </CardTitle>
              <InfoTooltip
                title="Journal Matching & Standards"
                content="Starter pack entries carry word limits, supported formats, and required reporting checklists across Biomedical, Mathematics, CS & AI/ML, and Physics & Engineering. Toggle All Subjects to browse cross-disciplinary venues."
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={showAllSubjects ? "secondary" : "outline"}
                onClick={() => {
                  setShowAllSubjects((v) => !v);
                  if (showAllSubjects) setIncludeInactiveSubjects(false);
                }}
                data-testid="toggle-all-subjects-journals"
              >
                {showAllSubjects
                  ? "Show Project Subject"
                  : "All Active Fields"}
              </Button>
              {showAllSubjects && (
                <Button
                  size="sm"
                  variant={includeInactiveSubjects ? "secondary" : "ghost"}
                  onClick={() => setIncludeInactiveSubjects((v) => !v)}
                >
                  {includeInactiveSubjects ? "Active Fields Only" : "Include All 12"}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => setShowCustomJournal((v) => !v)}>
                + Custom Journal
              </Button>
              <AgentPromptButton
                prompt={agentPrompts.matchJournal(slug ?? "")}
                label="Match via Agent"
                size="xs"
                testId="ask-agent-match-journal"
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-2.5">
            <Input
              aria-label="Search journals"
              placeholder="Search journal, publisher, or checklist..."
              value={journalSearch}
              onChange={(e) => setJournalSearch(e.target.value)}
              className="h-8 text-xs"
            />
            {showCustomJournal && (
              <form
                className="grid grid-cols-1 gap-2 rounded-md border border-border bg-muted/30 p-3 text-xs sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (cjName.trim()) addCustomJournalM.mutate();
                }}
              >
                <Input placeholder="Journal Name *" value={cjName} onChange={(e) => setCjName(e.target.value)} />
                <Input placeholder="Publisher" value={cjPub} onChange={(e) => setCjPub(e.target.value)} />
                <Input type="number" placeholder="Abstract max words" value={cjAbsMax} onChange={(e) => setCjAbsMax(e.target.value)} />
                <Input placeholder="Author guidelines URL" value={cjUrl} onChange={(e) => setCjUrl(e.target.value)} />
                <div className="flex gap-2 sm:col-span-2">
                  <Button size="sm" type="submit" disabled={!cjName.trim() || addCustomJournalM.isPending}>
                    Save Custom Journal
                  </Button>
                  <Button size="sm" type="button" variant="ghost" onClick={() => setShowCustomJournal(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            )}
            {journalsQ.isPending ? (
              <div className="space-y-2" aria-busy="true">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-14 w-full" />
                ))}
              </div>
            ) : filteredJournals.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                No journals match &ldquo;{journalSearch.trim()}&rdquo;.
              </p>
            ) : (
              <div className="space-y-2 pr-1 lg:max-h-[460px] lg:overflow-y-auto">
              {filteredJournals.map((j) => {
                const isSelected = targetJournalId === j.id;
                const isCustom = j.is_custom === true || (j.is_custom === undefined && j.id.startsWith("custom_"));
                return (
                  <div
                    key={j.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-3 rounded-md border bg-background p-3 text-xs",
                      isSelected ? "border-primary/60 bg-primary/5" : "border-border"
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-semibold text-foreground">
                        <span>
                          {j.short_name || j.name} — {j.publisher || "Custom"}
                        </span>
                        {j.domain_pack && (
                          <Tag>
                            {packShortLabels.get(j.domain_pack) ?? j.domain_pack}
                          </Tag>
                        )}
                        {safeExternalHref(j.official_url) && (
                          <a
                            href={safeExternalHref(j.official_url)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open ${j.short_name} author guidelines`}
                            className="text-muted-foreground hover:text-primary"
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {(j.formats ?? []).join(", ") || "latex"} · Abstract ≤{j.abstract_max_words ?? 250}w · Checklists:{" "}
                        {(j.checklists ?? []).join(", ") || "—"}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isSelected ? (
                        <Status tone="success">
                          <Check className="h-3 w-3" aria-hidden="true" />
                          Selected
                        </Status>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={selectJournalM.isPending}
                          onClick={() => selectJournalM.mutate(j)}
                        >
                          Select
                        </Button>
                      )}
                      {isCustom && (
                        <button
                          type="button"
                          aria-label={`Delete custom journal ${j.name}`}
                          title="Delete custom journal"
                          onClick={async () => {
                            const ok = await askToConfirm({
                              title: `Delete ${j.name}?`,
                              body: "This removes the custom journal from your catalog.",
                              confirmLabel: "Delete",
                              danger: true,
                            });
                            if (ok) deleteJournalM.mutate(j.id);
                          }}
                          className="rounded p-1 text-muted-foreground transition-colors hover:bg-danger-fill/10 hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
            <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 pb-4">
              <div className="flex items-center gap-2">
                <CardTitle className="text-base">Template Request Queue</CardTitle>
                <InfoTooltip
                  title="Official Journal Templates"
                  side="left"
                  content="Queue a target journal's official LaTeX or Word template URL, then upload the downloaded archive directly into manuscript/template/."
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <form
                className="flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (tplJournal.trim()) queueTplM.mutate();
                }}
              >
                <Input
                  className="min-w-[140px] flex-1"
                  placeholder="Journal name"
                  value={tplJournal}
                  onChange={(e) => setTplJournal(e.target.value)}
                />
                <Input
                  className="min-w-[180px] flex-1"
                  placeholder="Official template URL"
                  value={tplUrl}
                  onChange={(e) => setTplUrl(e.target.value)}
                />
                <Button size="sm" type="submit" disabled={!tplJournal.trim() || queueTplM.isPending}>
                  Queue
                </Button>
              </form>

              {templates.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  No template requests queued yet.
                </p>
              ) : (
                templates.map((t) => {
                  const isUploaded = t.status === "uploaded";
                  const isDragTarget = templateDragId === t.id;
                  const isUploading = uploadingTemplateId === t.id;
                  return (
                    <div
                      key={t.id}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setTemplateDragId(t.id);
                      }}
                      onDragLeave={(e) => {
                        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                        setTemplateDragId((cur) => (cur === t.id ? null : cur));
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setTemplateDragId(null);
                        const dropped = Array.from(e.dataTransfer.files);
                        if (dropped.length > 0) void uploadMultipleTemplateFiles(t.id, dropped);
                      }}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background p-2.5 text-xs transition-colors",
                        isDragTarget
                          ? "border-primary bg-primary/5 ring-2 ring-primary/25"
                          : "border-border"
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                          {t.official_url ? (
                            <a
                              href={safeExternalHref(t.official_url)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 hover:text-primary hover:underline"
                            >
                              <span>{t.journal_name}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                            </a>
                          ) : (
                            <span>{t.journal_name}</span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <Status tone={isUploaded ? "success" : "neutral"} className="capitalize">
                            {t.status}
                          </Status>
                          {isUploaded && (
                            <Link
                              to={`/projects/${encodeURIComponent(slug ?? "")}/files?dir=manuscript%2Ftemplate`}
                              className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
                            >
                              Open template files
                              <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                            </Link>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <label className={cn("cursor-pointer", isUploading && "pointer-events-none opacity-60")}>
                          <input
                            type="file"
                            multiple
                            className="hidden"
                            disabled={isUploading}
                            onChange={(e) => {
                              const files = Array.from(e.target.files ?? []);
                              if (files.length > 0) void uploadMultipleTemplateFiles(t.id, files);
                              e.target.value = "";
                            }}
                          />
                          <span
                            className={cn(
                              "inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors",
                              isUploaded
                                ? "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                                : "border-border bg-background text-foreground hover:bg-accent"
                            )}
                          >
                            <Upload className="h-3 w-3" aria-hidden="true" />
                            {isUploading ? "Uploading..." : isUploaded ? "Replace" : "Upload"}
                          </span>
                        </label>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs text-danger"
                          onClick={() => deleteTemplateM.mutate(t.id)}
                        >
                          Delete
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </div>

        {/* Persisted Reporting Checklists */}
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">
                Reporting Checklists ({checklists.length})
              </CardTitle>
              {checklistsQ.data && (
                <Tag className="tabular-nums">
                  {checklistsQ.data.completed_count}/{checklistsQ.data.total_count} saved
                </Tag>
              )}
              <InfoTooltip
                title="Persisted Reporting Standards"
                content="Reporting checklists for the project's subject pack are persisted in SQLite per project. Ticks survive page reloads and can be reviewed alongside your target journal requirement."
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowAllChecklists((v) => !v)}
            >
              {showAllChecklists ? "Focus Active Checklist" : `Show All ${checklists.length}`}
            </Button>
          </CardHeader>

          <CardContent className="space-y-4">
            {checklists.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {checklists.map((cl) => {
                  const isActive = !showAllChecklists && cl.id === effectiveActiveChecklistId;
                  const isRecommended = cl.id === recommendedId;
                  const complete = cl.total_count > 0 && cl.completed_count === cl.total_count;
                  return (
                    <button
                      key={cl.id}
                      type="button"
                      onClick={() => {
                        setShowAllChecklists(false);
                        setActiveChecklistId(cl.id);
                      }}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                        isActive
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-foreground hover:bg-accent"
                      )}
                    >
                      <span>{cl.title}</span>
                      {isRecommended && (
                        <span
                          className={cn(
                            "text-xs", isActive ? "text-primary-foreground" : "text-primary"
                          )}
                        >
                          Recommended
                        </span>
                      )}
                      <span
                        className={cn(
                          "text-xs tabular-nums",
                          isActive ? "text-primary-foreground" : complete ? "text-success" : "text-muted-foreground"
                        )}
                      >
                        {cl.completed_count}/{cl.total_count}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {checklistsQ.isPending ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Skeleton className="h-36 w-full" />
                <Skeleton className="h-36 w-full" />
              </div>
            ) : (
              <div className={cn("grid gap-4", showAllChecklists ? "md:grid-cols-2" : "grid-cols-1")}>
                {visibleChecklists.map((cl) => (
                  <div
                    key={cl.id}
                    className="rounded-md border border-border bg-background p-4 text-xs"
                  >
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold text-foreground">
                        <span>{cl.title}</span>
                        {cl.id === recommendedId && (
                          <Tag className="text-primary">
                            Recommended for {reportingStandard}
                          </Tag>
                        )}
                      </div>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {cl.completed_count}/{cl.total_count}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      {cl.items.map((it) => {
                        const noteKey = `${cl.id}:${it.id}`;
                        const showNote = Boolean(it.note?.trim()) || Boolean(openChecklistNoteIds[noteKey]);
                        return (
                          <div key={it.id} className="space-y-1 rounded border border-border/60 bg-card/50 p-2">
                            <div className="flex items-start justify-between gap-2">
                              <label className="flex flex-1 cursor-pointer items-start gap-2.5 leading-snug">
                                <input
                                  type="checkbox"
                                  checked={it.checked}
                                  onChange={(e) =>
                                    toggleChecklistM.mutate({
                                      checklistId: cl.id,
                                      itemId: it.id,
                                      checked: e.target.checked,
                                    })
                                  }
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-border accent-primary"
                                />
                                <span
                                  className={
                                    it.checked ? "text-muted-foreground line-through" : "text-foreground"
                                  }
                                >
                                  {it.label}
                                </span>
                              </label>
                              {!showNote && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenChecklistNoteIds((prev) => ({ ...prev, [noteKey]: true }))
                                  }
                                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                                >
                                  + Note
                                </button>
                              )}
                            </div>
                            {showNote && (
                              <input
                                key={`${cl.id}:${it.id}:${it.note ?? ""}`}
                                type="text"
                                defaultValue={it.note ?? ""}
                                placeholder="Evidence note / section ref..."
                                onBlur={(e) => {
                                  if (e.target.value !== (it.note ?? "")) {
                                    updateChecklistNoteM.mutate({
                                      checklistId: cl.id,
                                      itemId: it.id,
                                      note: e.target.value,
                                    });
                                  }
                                }}
                                className="h-6 w-full rounded border border-border bg-background px-2 text-xs text-muted-foreground focus:text-foreground focus:outline-none"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
        </div>
      )}

      {activeTab === "review" && (
        <div
          id="submission-panel-review"
          role="tabpanel"
          aria-labelledby="submission-tab-review"
          className="space-y-4"
        >
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-4">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-primary" aria-hidden="true" />
                <CardTitle className="text-base">Multi-Agent Peer Review Packets</CardTitle>
                <InfoTooltip
                  title="Read-Only Reviewer Packets"
                  side="left"
                  content="Generates isolated, read-only packets for 3 reviewer personas (methods/stats, domain expert, editor). Reviewers inspect snapshots without write access to your manuscript or datasets."
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <AgentPromptButton
                  prompt={agentPrompts.preparePeerReview(slug ?? "")}
                  label="Review via Agent"
                  size="xs"
                  variant="secondary"
                  testId="ask-agent-peer-review"
                />
                <Button size="sm" disabled={packetM.isPending} onClick={() => packetM.mutate()}>
                  Prepare Round
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {packets.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  No peer-review rounds created yet. Prepare a read-only 3-reviewer packet or ask your agent to simulate review.
                </p>
              ) : (
                packets.map((p) => {
                  const isOpen = expandedPacketId === p.id;
                  const verdictClass = (verdict: string) => {
                    if (verdict === "accept") {
                      return "border-success-fill/40 bg-success-fill/10 text-success";
                    }
                    if (verdict === "minor_revision") {
                      return "border-warning-fill/40 bg-warning-fill/10 text-warning";
                    }
                    if (verdict === "major_revision" || verdict === "reject") {
                      return "border-danger-fill/40 bg-danger-fill/10 text-danger";
                    }
                    return "";
                  };
                  return (
                    <div
                      key={p.id}
                      className="rounded-md border border-border bg-background text-xs"
                    >
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setExpandedPacketId(isOpen ? null : p.id)}
                        className="flex w-full items-center justify-between gap-2 p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
                      >
                        <div className="flex items-center gap-2 font-medium text-foreground tabular-nums">
                          {isOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                          )}
                          <span>Round {p.round_num}</span>
                        </div>
                        <span className="text-muted-foreground tabular-nums">
                          {p.reports.length}/{p.roles.length} submitted
                        </span>
                      </button>

                      {!isOpen && (
                        <div className="flex flex-wrap gap-1.5 px-3 pb-3">
                          {p.roles.map((r) => (
                            <Tag key={r.title}>
                              {r.title}
                            </Tag>
                          ))}
                        </div>
                      )}

                      {isOpen && (() => {
                        const matchReportForRole = (r: { role?: string; title: string }) =>
                          p.reports.find(
                            (rep) =>
                              (r.role && rep.reviewer_role === r.role) ||
                              rep.reviewer_role === r.title
                          );
                        const allSubmitted =
                          p.roles.length > 0 && p.roles.every((r) => Boolean(matchReportForRole(r)));
                        const personasExpanded =
                          showPersonasByPacket[p.id] !== undefined
                            ? showPersonasByPacket[p.id]
                            : !allSubmitted;

                        return (
                          <div className="space-y-4 border-t border-border/70 p-3">
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                  Reviewer Personas ({p.roles.length})
                                  {allSubmitted && " · All submitted"}
                                </div>
                                {allSubmitted && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setShowPersonasByPacket((prev) => ({
                                        ...prev,
                                        [p.id]: !personasExpanded,
                                      }))
                                    }
                                    className="text-xs font-medium text-primary hover:underline"
                                  >
                                    {personasExpanded ? "Hide personas" : "Show personas"}
                                  </button>
                                )}
                              </div>
                              {personasExpanded &&
                                p.roles.map((r) => {
                                  const matchedReport = matchReportForRole(r);
                                  return (
                                    <div
                                      key={r.title}
                                      className="space-y-1.5 rounded-md border border-border/80 bg-muted/20 p-2.5"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="font-semibold text-foreground">{r.title}</span>
                                        {matchedReport ? (
                                          <div className="flex items-center gap-1.5">
                                            <Status tone="success">
                                              Submitted
                                            </Status>
                                            <Tag
                                              className={cn(
                                                "capitalize",
                                                verdictClass(matchedReport.verdict)
                                              )}
                                            >
                                              {matchedReport.verdict.replace(/_/g, " ")}
                                            </Tag>
                                          </div>
                                        ) : (
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            className="h-6 gap-1 px-2 text-xs"
                                            onClick={() => {
                                              void copyToClipboard(r.prompt, { label: `prompt for ${r.title}`, silent: true }).then(
                                                (res) =>
                                                  pushToast(
                                                    res.ok ? `Copied prompt for ${r.title}` : res.error || "Copy failed",
                                                    res.ok ? "default" : "destructive"
                                                  )
                                              );
                                            }}
                                          >
                                            <Copy className="h-3 w-3" aria-hidden="true" />
                                            Copy Reviewer Prompt
                                          </Button>
                                        )}
                                      </div>
                                      {r.focus && (
                                        <p className="text-xs leading-relaxed text-muted-foreground">
                                          {r.focus}
                                        </p>
                                      )}
                                    </div>
                                  );
                                })}
                            </div>

                            <div className="space-y-2">
                              <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                Submitted Reports ({p.reports.length})
                              </div>
                              {p.reports.length === 0 ? (
                                <p className="rounded-md border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
                                  No reviewer reports submitted yet for Round {p.round_num}. Copy a persona prompt above to run an independent read-only review.
                                </p>
                              ) : (
                                p.reports.map((rep) => (
                                  <div
                                    key={rep.id}
                                    className="space-y-2 rounded-md border border-border bg-card p-3"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="font-mono text-xs font-semibold text-foreground">
                                        {rep.reviewer_role}
                                      </span>
                                      <Tag
                                        className={cn(
                                          "capitalize",
                                          verdictClass(rep.verdict)
                                        )}
                                      >
                                        {rep.verdict.replace(/_/g, " ")}
                                      </Tag>
                                    </div>
                                    {rep.summary && (
                                      <p className="text-xs leading-relaxed text-muted-foreground">
                                        <AutoLinkProjectFiles slug={slug} text={rep.summary} />
                                      </p>
                                    )}
                                    {rep.findings && rep.findings.length > 0 && (
                                      <div className="space-y-1.5 border-t border-border/60 pt-2">
                                        {rep.findings.map((f, fIdx) => (
                                          <div
                                            key={fIdx}
                                            className="rounded border border-border/60 bg-background px-2.5 py-1.5 text-xs"
                                          >
                                            <div className="flex flex-wrap items-center gap-1.5">
                                              {f.severity && (
                                                <Status
                                                  tone={
                                                    f.severity === "high" ||
                                                    f.severity === "major" ||
                                                    f.severity === "critical"
                                                      ? "danger"
                                                      : "warning"
                                                  } className="capitalize"
                                                >
                                                  {f.severity}
                                                </Status>
                                              )}
                                              {f.section && (
                                                <span className="font-mono text-xs text-muted-foreground">
                                                  <AutoLinkProjectFiles slug={slug} text={f.section} />
                                                </span>
                                              )}
                                            </div>
                                            {(f.finding || f.issue || f.detail) && (
                                              <p className="mt-1 text-foreground">
                                                <AutoLinkProjectFiles
                                                  slug={slug}
                                                  text={f.finding || f.issue || f.detail}
                                                />
                                              </p>
                                            )}
                                            {f.recommendation && (
                                              <p className="mt-0.5 text-muted-foreground">
                                                Recommendation:{" "}
                                                <AutoLinkProjectFiles
                                                  slug={slug}
                                                  text={f.recommendation}
                                                />
                                              </p>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          {/* AI Twin (collapsible, below Peer Review) */}
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-expanded={showAiTwin}
                  onClick={() => setShowAiTwin((v) => !v)}
                  className="flex items-center gap-2 text-left text-sm font-semibold text-foreground hover:text-primary"
                >
                  {showAiTwin ? (
                    <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  )}
                  <span>AI Twin (Machine-Readable Spec &amp; .ors/ Graph)</span>
                </button>
                <InfoTooltip
                  title="Dual-Format Publishing"
                  content="Compiles a parallel AI-native companion bundle (RO-Crate 1.1, Croissant 1.0 schema/0-row PHI stubs, JSON-LD Claim-Evidence Graph, Repro DAG, CITATION.cff, Ed25519 signature) plus a <1,700-token live .ors/manifest.json for instant cross-harness switching."
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void copyToClipboard(
                      [
                        `Resume OpenResearchStudio project "${slug}".`,
                        `1. Read \`.ors/manifest.json\` (or call \`studio__project_overview("${slug}")\`) and search Second Brain memory with \`studio__memory_search\` first, then follow \`.ors/claims_index.json\` and \`.ors/repro_recipe.json\`.`,
                        "2. Keep literature reviews comprehensive (>=50-100+ screened papers where warranted), read/fetch full-text PDFs instead of abstract-only summaries (queue paywalled papers for human retrieval), and verify dataset provenance independently.",
                        "3. Delegate independent parallel tasks (screening, baseline comparisons, 3-persona peer reviews) to sub-agents when supported, and record durable lessons learned via `studio__memory_record` (`lab_context`, `lessons_learned`, `preferences`, or `study_summaries`).",
                      ].join("\n"),
                      { label: "cross-harness resume prompt", silent: true }
                    ).then((res) => {
                      pushToast(
                        res.ok ? "Copied cross-harness resume prompt" : res.error || "Clipboard unavailable",
                        res.ok ? "default" : "destructive"
                      );
                    });
                  }}
                >
                  Copy Resume Prompt
                </Button>
              </div>
            </div>
            {showAiTwin && (
              <CardContent className="space-y-3 border-t border-border pt-4 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="outline" disabled={rebuildTwinM.isPending} onClick={() => rebuildTwinM.mutate()}>
                    {rebuildTwinM.isPending ? "Rebuilding..." : "Rebuild .ors/"}
                  </Button>
                  <Button size="sm" variant="outline" disabled={verifyBundleM.isPending} onClick={() => verifyBundleM.mutate(undefined)}>
                    {verifyBundleM.isPending ? "Verifying..." : "Verify Latest Bundle"}
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <div className="rounded-md border border-border bg-background p-2.5">
                    <div className="text-xs uppercase text-muted-foreground">Manifest Token Budget</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                      {aiTwinQ.data ? `${aiTwinQ.data.manifest_tokens_est} / 1,625 tok` : "—"}
                    </div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {aiTwinQ.data ? `${aiTwinQ.data.manifest_chars} / ${aiTwinQ.data.budget_chars} chars` : ""}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-background p-2.5">
                    <div className="text-xs uppercase text-muted-foreground">Indexed Claims</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                      {aiTwinQ.data?.claims_count ?? 0}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-background p-2.5">
                    <div className="text-xs uppercase text-muted-foreground">Repro DAG Steps</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
                      {aiTwinQ.data?.repro_recipe?.step_count ?? 0}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-background p-2.5">
                    <div className="text-xs uppercase text-muted-foreground">Ed25519 Signing Key</div>
                    <div className="mt-0.5 break-all font-mono text-xs font-semibold">
                      {aiTwinQ.data?.signing_key_fingerprint ?? "—"}
                    </div>
                  </div>
                </div>
                {verifyResult && (
                  <div className="rounded border border-border bg-muted/30 p-2 font-mono text-xs">
                    Bundle verify (
                    <AutoLinkProjectFiles slug={slug} text={String(verifyResult.bundle)} />
                    ):{" "}
                    <strong className={verifyResult.ok ? "text-success" : "text-danger"}>
                      {verifyResult.ok ? "VERIFIED" : "FAILED"}
                    </strong>{" "}
                    · checked={String(verifyResult.checked_files)} · sig={String(verifyResult.signature_verified ?? "unsigned")}
                  </div>
                )}
              </CardContent>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

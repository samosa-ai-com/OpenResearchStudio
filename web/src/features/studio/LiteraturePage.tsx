import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FolderOpen,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { plural } from "@/lib/labels";
import { safeExternalHref } from "@/lib/urls";
import { pushToast } from "@/components/ui/toast";
import { copyToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { agentPrompts } from "./agentPrompts";
import { LiteratureConstellation } from "./LiteratureConstellation";
import { studioApi } from "./studioApi";

interface PaperRow {
  id: string;
  title: string;
  year: number | null;
  venue: string;
  doi: string | null;
  abstract?: string;
  purpose: string;
  source_db: string;
  symlink_path: string | null;
  oa_pdf_url?: string | null;
  is_retracted: boolean;
}

interface PaywallRow {
  id: string;
  title: string;
  doi: string | null;
  publisher_url: string;
  status: string;
  priority: number;
}

interface SearchPaperResult {
  title: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  pmid?: string;
  arxiv_id?: string;
  abstract?: string;
  source_db?: string;
  oa_pdf_url?: string;
  is_oa?: boolean;
  publisher_url?: string;
}

interface PapersSummary {
  total: number;
  purpose_counts: {
    "core-cited": number;
    "protocol-advisory": number;
    background: number;
    excluded?: number;
    other: number;
  };
  pdf_counts?: {
    has_pdf: number;
    oa_available: number;
    no_pdf: number;
  };
  year_counts: Array<{ year: number; count: number }>;
  saved_keys: string[];
}

interface PapersListResponse {
  papers: PaperRow[];
  total?: number;
  limit?: number;
  offset?: number;
  summary?: PapersSummary;
}

interface PaywallCounts {
  queued: number;
  opened: number;
  resolved: number;
  skipped: number;
  open: number;
  closed: number;
  all: number;
}

interface PaywallListResponse {
  items: PaywallRow[];
  total?: number;
  counts?: PaywallCounts;
  queued_keys?: string[];
  limit?: number | null;
  offset?: number;
}

type PaperSortOption = "recent" | "year_desc" | "year_asc" | "title_asc" | "purpose_asc";
type PaperPdfFilter = "all" | "has_pdf" | "oa_available" | "no_pdf";
type PaywallStatusFilter = "open" | "closed" | "all";
type PaywallSortOption = "priority_asc" | "recent" | "title_asc";

function normKey(doi?: string | null, title?: string | null): string {
  if (doi && doi.trim()) return `doi:${doi.trim().toLowerCase()}`;
  return `title:${(title ?? "").trim().toLowerCase()}`;
}

export default function LiteraturePage() {
  const { slug } = useParams();
  const qc = useQueryClient();
  const [purposeFilter, setPurposeFilter] = useState("");
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchPaperResult[]>([]);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [queueingKey, setQueueingKey] = useState<string | null>(null);
  const [savePurposeByKey, setSavePurposeByKey] = useState<Record<string, string>>({});
  const [expandedPaperId, setExpandedPaperId] = useState<string | null>(null);
  const [confirmUnlinkId, setConfirmUnlinkId] = useState<string | null>(null);
  const [paywallDragOver, setPaywallDragOver] = useState(false);
  const [uploadingPdfs, setUploadingPdfs] = useState(false);

  const projectRootQ = useQuery({
    queryKey: ["studio", "project", slug],
    enabled: Boolean(slug),
    queryFn: () => studioApi.get<{ project: { root_path?: string } }>(`/projects/${slug}`),
  });
  const pdfsFsPath = projectRootQ.data?.project?.root_path
    ? `${projectRootQ.data.project.root_path.replace(/\/+$/, "")}/literature/pdfs`
    : "";

  const [savedSearch, setSavedSearch] = useState("");
  const [debouncedSavedSearch, setDebouncedSavedSearch] = useState("");
  const [pdfStatusFilter, setPdfStatusFilter] = useState<PaperPdfFilter>("all");
  const [paperSort, setPaperSort] = useState<PaperSortOption>("recent");
  const [papersPage, setPapersPage] = useState(1);
  const [papersPageSize, setPapersPageSize] = useState(15);
  const [viewMode, setViewMode] = useState<"list" | "map">("list");

  const [paywallSearch, setPaywallSearch] = useState("");
  const [debouncedPaywallSearch, setDebouncedPaywallSearch] = useState("");
  const [paywallStatusFilter, setPaywallStatusFilter] = useState<PaywallStatusFilter>("open");
  const [paywallSort, setPaywallSort] = useState<PaywallSortOption>("priority_asc");
  const [paywallPage, setPaywallPage] = useState(1);
  const [paywallPageSize, setPaywallPageSize] = useState(10);

  useEffect(() => {
    const id = window.setTimeout(() => {
      const next = savedSearch.trim();
      if (next !== debouncedSavedSearch) {
        setDebouncedSavedSearch(next);
        setPapersPage(1);
      }
    }, 250);
    return () => window.clearTimeout(id);
  }, [savedSearch, debouncedSavedSearch]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      const next = paywallSearch.trim();
      if (next !== debouncedPaywallSearch) {
        setDebouncedPaywallSearch(next);
        setPaywallPage(1);
      }
    }, 250);
    return () => window.clearTimeout(id);
  }, [paywallSearch, debouncedPaywallSearch]);

  useEffect(() => {
    setPapersPage(1);
    setPaywallPage(1);
  }, [slug]);

  const encodedSlug = encodeURIComponent(slug ?? "");
  const papersOffset = (papersPage - 1) * papersPageSize;
  const papersQ = useQuery({
    queryKey: [
      "studio",
      "papers",
      slug,
      purposeFilter,
      debouncedSavedSearch,
      pdfStatusFilter,
      paperSort,
      papersPage,
      papersPageSize,
    ],
    enabled: Boolean(slug),
    placeholderData: keepPreviousData,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (purposeFilter) qs.set("purpose", purposeFilter);
      if (debouncedSavedSearch) qs.set("q", debouncedSavedSearch);
      qs.set("sort", paperSort);
      qs.set("pdf_status", pdfStatusFilter);
      qs.set("limit", String(papersPageSize));
      qs.set("offset", String(papersOffset));
      qs.set("include_summary", "true");
      return studioApi.get<PapersListResponse>(`/projects/${encodedSlug}/papers?${qs.toString()}`);
    },
  });

  const mapPapersQ = useQuery({
    queryKey: ["studio", "papers", slug, "constellation-map", purposeFilter, debouncedSavedSearch, pdfStatusFilter],
    enabled: Boolean(slug) && viewMode === "map",
    queryFn: () => {
      const qs = new URLSearchParams();
      if (purposeFilter) qs.set("purpose", purposeFilter);
      if (debouncedSavedSearch) qs.set("q", debouncedSavedSearch);
      qs.set("pdf_status", pdfStatusFilter);
      qs.set("limit", "150");
      qs.set("offset", "0");
      return studioApi.get<PapersListResponse>(`/projects/${encodedSlug}/papers?${qs.toString()}`);
    },
  });

  const fetchOaPdfM = useMutation({
    mutationFn: (paperId: string) =>
      studioApi.post<{ size_bytes: number; fulltext_chars: number }>(
        `/projects/${slug}/papers/${paperId}/fetch-pdf`,
        {}
      ),
    onSuccess: (d) => {
      pushToast(`Downloaded OA PDF (${Math.round(d.size_bytes / 1024)} KB, indexed ${d.fulltext_chars} chars)`);
      void qc.invalidateQueries({ queryKey: ["studio", "papers", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const paywallOffset = (paywallPage - 1) * paywallPageSize;
  const paywallQ = useQuery({
    queryKey: [
      "studio",
      "paywall",
      slug,
      paywallStatusFilter,
      debouncedPaywallSearch,
      paywallSort,
      paywallPage,
      paywallPageSize,
    ],
    enabled: Boolean(slug),
    placeholderData: keepPreviousData,
    queryFn: () => {
      const qs = new URLSearchParams();
      qs.set("status", paywallStatusFilter);
      if (debouncedPaywallSearch) qs.set("q", debouncedPaywallSearch);
      qs.set("sort", paywallSort);
      qs.set("limit", String(paywallPageSize));
      qs.set("offset", String(paywallOffset));
      return studioApi.get<PaywallListResponse>(`/projects/${encodedSlug}/paywall-queue?${qs.toString()}`);
    },
  });

  const searchM = useMutation({
    mutationFn: () =>
      studioApi.post<{ papers: SearchPaperResult[] }>("/literature/search", {
        query,
        limit_per_source: 20,
      }),
    onSuccess: (d) => {
      setSearchResults(d.papers);
      pushToast(`Found ${d.papers.length} deduplicated papers`);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const savePaperM = useMutation({
    mutationFn: async (r: SearchPaperResult) => {
      const k = normKey(r.doi, r.title);
      const chosenPurpose = savePurposeByKey[k] ?? "core-cited";
      setSavingKey(k);
      return studioApi.post(`/projects/${slug}/papers`, {
        title: r.title,
        authors: r.authors ?? [],
        year: r.year ?? null,
        venue: r.venue ?? "",
        doi: r.doi ?? null,
        pmid: r.pmid ?? null,
        arxiv_id: r.arxiv_id ?? null,
        abstract: r.abstract ?? "",
        source_db: r.source_db ?? "openalex",
        oa_pdf_url: r.oa_pdf_url ?? null,
        purpose: chosenPurpose,
      });
    },
    onSuccess: (_, r) => {
      pushToast(`Saved "${r.title.slice(0, 48)}" to library`);
      void qc.invalidateQueries({ queryKey: ["studio", "papers", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setSavingKey(null),
  });

  const patchPaperPurposeM = useMutation({
    mutationFn: ({ paperId, purpose }: { paperId: string; purpose: string }) =>
      studioApi.patch(`/projects/${slug}/papers/${paperId}`, { purpose }),
    onSuccess: () => {
      pushToast("Updated paper purpose");
      void qc.invalidateQueries({ queryKey: ["studio", "papers", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const unlinkPaperM = useMutation({
    mutationFn: (paperId: string) => studioApi.del(`/projects/${slug}/papers/${paperId}`),
    onSuccess: () => {
      pushToast("Unlinked paper from project");
      setConfirmUnlinkId(null);
      void qc.invalidateQueries({ queryKey: ["studio", "papers", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const deletePaywallM = useMutation({
    mutationFn: (queueId: string) =>
      studioApi.del(`/projects/${slug}/paywall-queue/${queueId}`),
    onSuccess: () => {
      pushToast("Removed item from paywall queue");
      void qc.invalidateQueries({ queryKey: ["studio", "paywall", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const resolvePaywallM = useMutation({
    mutationFn: ({ queueId, status }: { queueId: string; status: "resolved" | "skipped" | "queued" }) =>
      studioApi.patch(`/projects/${slug}/paywall-queue/${queueId}`, { status }),
    onSuccess: (_, vars) => {
      pushToast(`Marked paywall item as ${vars.status}`);
      void qc.invalidateQueries({ queryKey: ["studio", "paywall", slug] });
      void qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      void qc.invalidateQueries({ queryKey: ["studio", "human-requests"] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const queuePaywallM = useMutation({
    mutationFn: async (r: SearchPaperResult) => {
      setQueueingKey(normKey(r.doi, r.title));
      const url = r.publisher_url || (r.doi ? `https://doi.org/${r.doi}` : "");
      return studioApi.post(`/projects/${slug}/paywall-queue`, {
        items: [
          {
            title: r.title,
            authors: r.authors ?? [],
            doi: r.doi ?? null,
            publisher_url: url,
            priority: 2,
          },
        ],
      });
    },
    onSuccess: (_, r) => {
      pushToast(`Queued "${r.title.slice(0, 48)}" for institutional download`);
      void qc.invalidateQueries({ queryKey: ["studio", "paywall", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
    onSettled: () => setQueueingKey(null),
  });

  const [pageDragOver, setPageDragOver] = useState(false);
  const rowUploadRef = useRef<HTMLInputElement | null>(null);
  const [targetQueueId, setTargetQueueId] = useState<string | null>(null);

  const openBatchM = useMutation({
    mutationFn: () =>
      studioApi.post<{ batch: PaywallRow[] }>(
        `/projects/${slug}/paywall-queue/next-batch?batch_size=10`
      ),
    onSuccess: (d) => {
      if (d.batch.length === 0) {
        pushToast("No queued paywalled papers left");
        return;
      }
      let blocked = 0;
      for (const item of d.batch) {
        const href = safeExternalHref(item.publisher_url);
        if (!href) continue;
        const win = window.open(href, "_blank", "noopener,noreferrer");
        if (!win) blocked += 1;
      }
      if (blocked > 0) {
        pushToast(
          `Browser blocked ${plural(blocked, "tab")}. Allow pop-ups for this site or click titles individually.`,
          "destructive"
        );
      } else {
        pushToast(`Opened ${plural(d.batch.length, "paper tab")} (capped at 10)`);
      }
      void qc.invalidateQueries({ queryKey: ["studio", "paywall", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const [bibText, setBibText] = useState("");
  const [showBibImport, setShowBibImport] = useState(false);

  const syncBibM = useMutation({
    mutationFn: () => studioApi.post<{ entry_count: number }>(`/projects/${slug}/papers/sync-bib`, {}),
    onSuccess: (d) => pushToast(`Synced ${d.entry_count} entry(ies) to manuscript/references.bib`),
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const importBibM = useMutation({
    mutationFn: () =>
      studioApi.post<{ imported_count: number }>(`/projects/${slug}/papers/import-bib`, {
        raw_text: bibText,
        purpose: "background",
      }),
    onSuccess: (d) => {
      pushToast(`Imported ${plural(d.imported_count, "paper")} & updated references.bib`);
      setBibText("");
      setShowBibImport(false);
      void qc.invalidateQueries({ queryKey: ["studio", "papers", slug] });
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const uploadMultiplePdfs = async (files: File[], queueId?: string | null) => {
    const validPdfs = files.filter((f) => {
      const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
      if (!isPdf) {
        pushToast(`Skipped non-PDF file: ${f.name}`, "destructive");
        return false;
      }
      return f.size > 0;
    });
    if (validPdfs.length === 0 || uploadingPdfs) return;
    setUploadingPdfs(true);
    let okCount = 0;
    try {
      for (const file of validPdfs) {
        const fd = new FormData();
        fd.append("file", file);
        if (queueId) fd.append("queue_id", queueId);
        try {
          await studioApi.post(`/projects/${slug}/paywall-queue/upload`, fd);
          okCount += 1;
        } catch (e) {
          pushToast(`Upload failed (${file.name}): ${(e as Error).message}`, "destructive");
        }
      }
      if (okCount > 0) {
        pushToast(`Uploaded ${okCount}/${plural(validPdfs.length, "PDF")}`);
        await qc.invalidateQueries({ queryKey: ["studio", "papers", slug] });
        await qc.invalidateQueries({ queryKey: ["studio", "paywall", slug] });
        await qc.invalidateQueries({ queryKey: ["studio", "live-status"] });
      }
    } finally {
      setUploadingPdfs(false);
      setTargetQueueId(null);
    }
  };

  const papers = useMemo(() => papersQ.data?.papers ?? [], [papersQ.data?.papers]);
  const papersTotal = papersQ.data?.total ?? papersQ.data?.summary?.total ?? papers.length;
  const papersTotalPages = Math.max(1, Math.ceil(papersTotal / papersPageSize));
  const papersSummary = papersQ.data?.summary;

  useEffect(() => {
    if (!papersQ.isPlaceholderData && papersPage > papersTotalPages) {
      setPapersPage(papersTotalPages);
    }
  }, [papersQ.isPlaceholderData, papersPage, papersTotalPages]);

  const paywallItems = useMemo(() => paywallQ.data?.items ?? [], [paywallQ.data?.items]);
  const paywallTotal = paywallQ.data?.total ?? paywallItems.length;
  const paywallTotalPages = Math.max(1, Math.ceil(paywallTotal / paywallPageSize));
  const paywallCounts = paywallQ.data?.counts;

  useEffect(() => {
    if (!paywallQ.isPlaceholderData && paywallPage > paywallTotalPages) {
      setPaywallPage(paywallTotalPages);
    }
  }, [paywallQ.isPlaceholderData, paywallPage, paywallTotalPages]);

  const savedSet = useMemo(() => {
    const s = new Set<string>();
    if (papersSummary?.saved_keys) {
      for (const k of papersSummary.saved_keys) s.add(k);
    } else {
      for (const p of papers) {
        s.add(normKey(p.doi, p.title));
        if (p.title) s.add(`title:${p.title.trim().toLowerCase()}`);
      }
    }
    return s;
  }, [papersSummary?.saved_keys, papers]);

  const queuedSet = useMemo(() => {
    const s = new Set<string>();
    if (paywallQ.data?.queued_keys) {
      for (const k of paywallQ.data.queued_keys) s.add(k);
    } else {
      for (const q of paywallItems) {
        if (q.status === "resolved" || q.status === "skipped") continue;
        s.add(normKey(q.doi, q.title));
        if (q.title) s.add(`title:${q.title.trim().toLowerCase()}`);
      }
    }
    return s;
  }, [paywallQ.data?.queued_keys, paywallItems]);

  const queuedCount = paywallCounts
    ? paywallCounts.queued
    : paywallItems.filter((q) => q.status === "queued").length;
  const paywallOpenCount = paywallCounts
    ? paywallCounts.open
    : paywallItems.filter((q) => q.status === "queued" || q.status === "opened").length;
  const paywallClosedCount = paywallCounts
    ? paywallCounts.closed
    : paywallItems.filter((q) => q.status === "resolved" || q.status === "skipped").length;
  const paywallAllCount = paywallCounts ? paywallCounts.all : paywallItems.length;

  const landscape = useMemo(() => {
    if (papersSummary) {
      const years = papersSummary.year_counts ?? [];
      const maxYearCount = Math.max(1, ...years.map((y) => y.count));
      return {
        total: papersSummary.total,
        purposeCounts: {
          "core-cited": papersSummary.purpose_counts["core-cited"] ?? 0,
          "protocol-advisory": papersSummary.purpose_counts["protocol-advisory"] ?? 0,
          background: papersSummary.purpose_counts.background ?? 0,
          other: (papersSummary.purpose_counts.other ?? 0) + (papersSummary.purpose_counts.excluded ?? 0),
        },
        years,
        maxYearCount,
        paywallOpen: paywallOpenCount,
      };
    }
    const purposeCounts = {
      "core-cited": 0,
      "protocol-advisory": 0,
      background: 0,
      other: 0,
    };
    const yearMap = new Map<number, number>();
    for (const p of papers) {
      if (p.purpose === "core-cited") purposeCounts["core-cited"] += 1;
      else if (p.purpose === "protocol-advisory") purposeCounts["protocol-advisory"] += 1;
      else if (p.purpose === "background") purposeCounts.background += 1;
      else purposeCounts.other += 1;
      if (typeof p.year === "number" && Number.isFinite(p.year)) {
        yearMap.set(p.year, (yearMap.get(p.year) ?? 0) + 1);
      }
    }
    const years = Array.from(yearMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([year, count]) => ({ year, count }));
    const maxYearCount = Math.max(1, ...years.map((y) => y.count));
    return {
      total: papers.length,
      purposeCounts,
      years,
      maxYearCount,
      paywallOpen: paywallOpenCount,
    };
  }, [papersSummary, papers, paywallOpenCount]);

  const hasActivePaperFilters = Boolean(
    purposeFilter || debouncedSavedSearch || pdfStatusFilter !== "all"
  );
  const papersDisplayOffset = papersQ.data?.offset ?? papersOffset;
  const papersRangeStart = papersTotal === 0 || papers.length === 0 ? 0 : papersDisplayOffset + 1;
  const papersRangeEnd = Math.min(papersDisplayOffset + papers.length, papersTotal);
  const paywallDisplayOffset = paywallQ.data?.offset ?? paywallOffset;
  const paywallRangeStart = paywallTotal === 0 || paywallItems.length === 0 ? 0 : paywallDisplayOffset + 1;
  const paywallRangeEnd = Math.min(paywallDisplayOffset + paywallItems.length, paywallTotal);
  const showLandscape = landscape.total > 0 || landscape.paywallOpen > 0;

  return (
    <div
      className="relative space-y-4"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          if (!pageDragOver) setPageDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setPageDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files?.length) return;
        e.preventDefault();
        setPageDragOver(false);
        void uploadMultiplePdfs(Array.from(e.dataTransfer.files));
      }}
    >
      <input
        ref={rowUploadRef}
        type="file"
        accept=".pdf,application/pdf"
        className="sr-only"
        aria-label="Upload PDF for queued paper"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length > 0) void uploadMultiplePdfs(files, targetQueueId);
          e.target.value = "";
        }}
      />
      {pageDragOver && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-background/80 backdrop-blur-xs">
          <div className="rounded-xl border-2 border-dashed border-primary bg-card px-8 py-6 text-center shadow-xl">
            <p className="text-base font-semibold text-foreground">Drop PDFs to add them</p>
            <p className="mt-1 text-xs text-muted-foreground">
              PDFs are SHA-256 deduplicated and matched to queued paywalled papers.
            </p>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              Literature & Shared PDF Library
            </h1>
            <InfoTooltip
              title="SHA-256 Global PDF Deduplication"
              content="Every uploaded or open-access PDF is hashed with SHA-256 and stored once in Studio's shared library. Projects link to PDFs via lightweight symlinks so identical papers are never duplicated across studies."
            />
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            OpenAlex + Europe PMC/PubMed + arXiv backbone. PDFs are SHA-256 deduplicated once globally and symlinked into each project.
          </p>
        </div>
        <AgentPromptButton
          prompt={agentPrompts.searchLiterature(slug ?? "")}
          label="Ask Agent to Search Literature"
          testId="ask-agent-search-literature"
        />
      </div>

      {/* Multi-Source Search & Literature Landscape (single row on desktop) */}
      <div className={cn("grid grid-cols-1 gap-4", showLandscape && "lg:grid-cols-2")}>
        <Card className="flex flex-col">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">Multi-Source Open-Access Search</CardTitle>
              <InfoTooltip
                title="Federated Literature Search"
                content="Queries OpenAlex, Europe PMC/PubMed, and arXiv in parallel, deduplicating results by DOI/title and flagging open-access vs subscription status."
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-2.5">
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (query.trim()) searchM.mutate();
              }}
            >
              <div className="flex flex-wrap gap-2">
                <Input
                  className="h-9 min-w-[180px] flex-1"
                  placeholder="Search OpenAlex, Europe PMC & arXiv..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <Button type="submit" size="sm" className="h-9" disabled={!query.trim() || searchM.isPending}>
                  <Search className="h-4 w-4" />
                  {searchM.isPending ? "Searching..." : "Search"}
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  onClick={() => syncBibM.mutate()}
                  disabled={syncBibM.isPending}
                >
                  Sync .bib
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  onClick={() => setShowBibImport((v) => !v)}
                >
                  Import BibTeX/RIS
                </Button>
              </div>
            </form>

          {showBibImport && (
            <div className="space-y-2 rounded-md border border-border bg-muted/20 p-3 text-xs">
              <textarea
                rows={5}
                value={bibText}
                onChange={(e) => setBibText(e.target.value)}
                placeholder="Paste BibTeX (@article{...}) or RIS (TY  - JOUR ...) entries here..."
                className="w-full rounded border border-input bg-background p-2 font-mono text-xs"
              />
              <div className="flex gap-2">
                <Button size="sm" disabled={!bibText.trim() || importBibM.isPending} onClick={() => importBibM.mutate()}>
                  {importBibM.isPending ? "Importing..." : "Import & Sync references.bib"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setShowBibImport(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {searchResults.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="tabular-nums">{plural(searchResults.length, "result")}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={() => setSearchResults([])}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                  Clear results
                </Button>
              </div>
              <div className="space-y-2 pr-1 lg:max-h-[380px] lg:overflow-y-auto">
              {searchResults.map((r, i) => {
                const key = normKey(r.doi, r.title);
                const isSaved =
                  savedSet.has(key) || savedSet.has(`title:${r.title.trim().toLowerCase()}`);
                const isQueued =
                  queuedSet.has(key) || queuedSet.has(`title:${r.title.trim().toLowerCase()}`);
                const extUrl =
                  r.publisher_url ||
                  (r.doi ? `https://doi.org/${r.doi}` : r.oa_pdf_url || "");
                return (
                  <div
                    key={`${r.doi ?? r.title}-${i}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-background px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate font-medium text-foreground" title={r.title}>
                        {r.title}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>
                          {r.venue} {r.year ? `(${r.year})` : ""}
                        </span>
                        {r.source_db && (
                          <Tag>
                            {r.source_db}
                          </Tag>
                        )}
                        {r.doi &&
                          (extUrl ? (
                            <a
                              href={safeExternalHref(extUrl)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 font-mono text-primary hover:underline"
                            >
                              {r.doi}
                              <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="font-mono">{r.doi}</span>
                          ))}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <Status tone={r.is_oa ? "success" : "neutral"}>
                        {r.is_oa ? "Open Access" : "Paywalled"}
                      </Status>

                      {isSaved ? (
                        <Status tone="success">
                          <Check className="h-3 w-3" aria-hidden="true" />
                          Saved
                        </Status>
                      ) : (
                        <>
                          <select
                            aria-label={`Purpose for ${r.title}`}
                            value={savePurposeByKey[key] ?? "core-cited"}
                            onChange={(e) =>
                              setSavePurposeByKey((prev) => ({
                                ...prev,
                                [key]: e.target.value,
                              }))
                            }
                            className="h-7 rounded-md border border-input bg-background px-1.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          >
                            <option value="core-cited">core-cited</option>
                            <option value="protocol-advisory">protocol-advisory</option>
                            <option value="background">background</option>
                          </select>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 px-2 text-xs"
                            disabled={savingKey === key}
                            onClick={() => savePaperM.mutate(r)}
                          >
                            <BookmarkPlus className="h-3 w-3" aria-hidden="true" />
                            {savingKey === key ? "Saving..." : "Save to Library"}
                          </Button>
                        </>
                      )}

                      {!r.is_oa &&
                        (isQueued ? (
                          <Status tone="warning">
                            <Clock className="h-3 w-3" aria-hidden="true" />
                            Queued
                          </Status>
                        ) : (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-7 gap-1 px-2 text-xs"
                            disabled={queueingKey === key}
                            onClick={() => queuePaywallM.mutate(r)}
                          >
                            <Clock className="h-3 w-3" aria-hidden="true" />
                            {queueingKey === key ? "Queueing..." : "Queue Paywall"}
                          </Button>
                        ))}
                    </div>
                  </div>
                );
              })}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

        {/* Literature Landscape Visual Strip */}
        {showLandscape && (
          <Card data-testid="literature-landscape-card" className="flex flex-col">
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    Literature Landscape
                  </h2>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {plural(landscape.total, "saved paper")} · {landscape.paywallOpen} paywalled queued
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Link
                    to={`/projects/${slug}/files?dir=literature`}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
                  >
                    Open Literature Files →
                  </Link>
                  <AgentPromptButton
                    prompt={agentPrompts.explainVisually(
                      slug ?? "",
                      "literature review & gap synthesis"
                    )}
                    label="Literature Visual Brief"
                    size="xs"
                    variant="secondary"
                    testId="ask-agent-lit-visual-brief"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-2">
                {/* Purpose stacked bar */}
                <div className="space-y-2">
                  <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Purpose Breakdown
                  </div>
                  <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
                    {landscape.total > 0 && (
                      <>
                        <div
                          className="h-full bg-hue-blue"
                          style={{ width: `${(landscape.purposeCounts["core-cited"] / landscape.total) * 100}%` }}
                          title={`core-cited: ${landscape.purposeCounts["core-cited"]}`}
                        />
                        <div
                          className="h-full bg-hue-violet"
                          style={{ width: `${(landscape.purposeCounts["protocol-advisory"] / landscape.total) * 100}%` }}
                          title={`protocol-advisory: ${landscape.purposeCounts["protocol-advisory"]}`}
                        />
                        <div
                          className="h-full bg-hue-teal"
                          style={{ width: `${(landscape.purposeCounts.background / landscape.total) * 100}%` }}
                          title={`background: ${landscape.purposeCounts.background}`}
                        />
                        <div
                          className="h-full bg-muted-foreground"
                          style={{ width: `${(landscape.purposeCounts.other / landscape.total) * 100}%` }}
                          title={`other: ${landscape.purposeCounts.other}`}
                        />
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-hue-blue" />
                      core-cited: {landscape.purposeCounts["core-cited"]}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-hue-violet" />
                      protocol-advisory: {landscape.purposeCounts["protocol-advisory"]}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-hue-teal" />
                      background: {landscape.purposeCounts.background}
                    </span>
                    {landscape.paywallOpen > 0 && (
                      <Status tone="warning">
                        {landscape.paywallOpen} paywalled queued
                      </Status>
                    )}
                  </div>
                </div>

                {/* Publication Year SVG Mini Bar Chart */}
                <div className="space-y-1">
                  <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Publication Year Distribution
                  </div>
                  {landscape.years.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No year metadata yet.</p>
                  ) : (
                    <svg
                      viewBox="0 0 320 84"
                      className="h-[76px] w-full text-foreground"
                      role="img"
                      aria-label="Publication year distribution"
                    >
                      {landscape.years.map((y, idx) => {
                        const slot = 300 / Math.max(1, landscape.years.length);
                        const barW = Math.max(8, Math.min(28, slot * 0.65));
                        const h = Math.max(4, (y.count / landscape.maxYearCount) * 40);
                        const x = 10 + idx * slot + (slot - barW) / 2;
                        const topY = 62 - h;
                        const step = Math.ceil(landscape.years.length / 6);
                        const distFromEnd = landscape.years.length - 1 - idx;
                        const showLabel =
                          landscape.years.length <= 8 ||
                          idx === 0 ||
                          idx === landscape.years.length - 1 ||
                          (idx % step === 0 && distFromEnd >= Math.max(1, Math.ceil(step / 2)));
                        return (
                          <g key={y.year}>
                            <rect
                              x={x}
                              y={topY}
                              width={barW}
                              height={h}
                              rx={2}
                              fill="var(--hue-blue)"
                              fillOpacity={0.85}
                            >
                              <title>{`${y.year}: ${plural(y.count, "paper")}`}</title>
                            </rect>
                            <text
                              x={x + barW / 2}
                              y={topY - 5}
                              textAnchor="middle"
                              fontSize="13"
                              fill="currentColor"
                              fillOpacity={0.65}
                            >
                              {y.count}
                            </text>
                            {showLabel && (
                              <text
                                x={x + barW / 2}
                                y={79}
                                textAnchor="middle"
                                fontSize="13"
                                fill="currentColor"
                                fillOpacity={0.65}
                              >
                                {y.year}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </svg>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Linked Papers & Paywall Queue */}
      <div className={cn("grid grid-cols-1 gap-4", (paywallOpenCount > 0 || paywallItems.length > 0) && "lg:grid-cols-12")}>
        <Card className={cn("flex flex-col", (paywallOpenCount > 0 || paywallItems.length > 0) && "lg:col-span-7")}>
          <CardHeader className="space-y-3 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-primary" aria-hidden="true" />
                <CardTitle className="text-base">Linked Papers</CardTitle>
                <span className="text-xs text-muted-foreground tabular-nums">({papersTotal})</span>
                <InfoTooltip
                  title="Global Library Symlinks"
                  content="Shows papers registered to this project. PDF files live once in the global SHA-256 library and are symlinked into your project folder."
                />
              </div>
              <div
                role="group"
                aria-label="Linked papers view mode"
                className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-xs"
              >
                <button
                  type="button"
                  data-testid="papers-view-list"
                  aria-pressed={viewMode === "list"}
                  onClick={() => setViewMode("list")}
                  className={cn(
                    "rounded px-2.5 py-1 font-medium transition-colors",
                    viewMode === "list"
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  List
                </button>
                <button
                  type="button"
                  data-testid="papers-view-map"
                  aria-pressed={viewMode === "map"}
                  onClick={() => setViewMode("map")}
                  className={cn(
                    "rounded px-2.5 py-1 font-medium transition-colors",
                    viewMode === "map"
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  Map
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="Search saved papers full text"
                placeholder="Search saved papers / PDFs..."
                value={savedSearch}
                onChange={(e) => setSavedSearch(e.target.value)}
                className="h-8 min-w-[160px] flex-1 text-xs"
              />
              <select
                aria-label="Filter papers by purpose"
                value={purposeFilter}
                onChange={(e) => {
                  setPurposeFilter(e.target.value);
                  setPapersPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="">All purposes</option>
                <option value="core-cited">core-cited</option>
                <option value="protocol-advisory">protocol-advisory</option>
                <option value="background">background</option>
                <option value="excluded">excluded</option>
              </select>
              <select
                aria-label="Filter papers by PDF availability"
                value={pdfStatusFilter}
                onChange={(e) => {
                  setPdfStatusFilter(e.target.value as PaperPdfFilter);
                  setPapersPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="all">All PDFs</option>
                <option value="has_pdf">Has PDF</option>
                <option value="oa_available">OA available</option>
                <option value="no_pdf">No PDF</option>
              </select>
              <select
                aria-label="Sort linked papers"
                value={paperSort}
                onChange={(e) => {
                  setPaperSort(e.target.value as PaperSortOption);
                  setPapersPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="recent">Sort: Recently added</option>
                <option value="year_desc">Sort: Year (newest)</option>
                <option value="year_asc">Sort: Year (oldest)</option>
                <option value="title_asc">Sort: Title (A–Z)</option>
                <option value="purpose_asc">Sort: Purpose</option>
              </select>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-3">
            {viewMode === "map" ? (
              <LiteratureConstellation
                papers={mapPapersQ.data?.papers ?? papers}
                projectSlug={slug}
                onSelectPaper={(paper) => {
                  setExpandedPaperId(paper.id);
                }}
              />
            ) : papersQ.isPending ? (
              <div className="space-y-2" aria-busy="true">
                {Array.from({ length: 3 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-14 w-full" />
                ))}
              </div>
            ) : papersQ.isError ? (
              <QueryErrorState
                compact
                title="Could not load linked papers"
                error={papersQ.error}
                onRetry={() => void papersQ.refetch()}
              />
            ) : papers.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground space-y-2">
                <p>
                  {hasActivePaperFilters && landscape.total > 0
                    ? "No linked papers match your current search or filters."
                    : "No papers linked yet. Search above or ask your agent to screen and save verified open-access papers."}
                </p>
                {hasActivePaperFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={() => {
                      setSavedSearch("");
                      setDebouncedSavedSearch("");
                      setPurposeFilter("");
                      setPdfStatusFilter("all");
                      setPapersPage(1);
                    }}
                  >
                    Clear filters
                  </Button>
                )}
              </div>
            ) : (
              <div className={cn("space-y-2.5 lg:max-h-[560px] lg:overflow-y-auto pr-1", papersQ.isPlaceholderData && "opacity-70 transition-opacity")}>
                {papers.map((p) => {
                const isExpanded = expandedPaperId === p.id;
                const isConfirmUnlink = confirmUnlinkId === p.id;
                const hasAbstract = Boolean(p.abstract && p.abstract.trim());
                return (
                  <div
                    key={p.id}
                    className="space-y-2 rounded-md border border-border bg-background p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        {hasAbstract ? (
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedPaperId(isExpanded ? null : p.id)}
                            className="inline-flex items-start gap-1 text-left font-medium leading-snug text-foreground hover:text-primary"
                          >
                            {isExpanded ? (
                              <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                            )}
                            <span>{p.title}</span>
                          </button>
                        ) : (
                          <span className="font-medium leading-snug text-foreground">{p.title}</span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {p.oa_pdf_url && !p.symlink_path && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-xs"
                            disabled={fetchOaPdfM.isPending}
                            onClick={() => fetchOaPdfM.mutate(p.id)}
                          >
                            Fetch PDF
                          </Button>
                        )}
                        {p.is_retracted && (
                          <Status tone="danger">
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            Retracted
                          </Status>
                        )}
                        <select
                          aria-label={`Purpose for linked paper ${p.title}`}
                          value={p.purpose}
                          disabled={patchPaperPurposeM.isPending}
                          onChange={(e) =>
                            patchPaperPurposeM.mutate({ paperId: p.id, purpose: e.target.value })
                          }
                          className="h-6 rounded border border-input bg-background px-1.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <option value="core-cited">core-cited</option>
                          <option value="protocol-advisory">protocol-advisory</option>
                          <option value="background">background</option>
                          <option value="excluded">excluded</option>
                        </select>
                        <button
                          type="button"
                          aria-label={`Remove ${p.title}`}
                          title="Unlink paper from project"
                          onClick={() => setConfirmUnlinkId(isConfirmUnlink ? null : p.id)}
                          className="rounded p-1 text-muted-foreground transition-colors hover:bg-danger-fill/10 hover:text-danger"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {isExpanded && hasAbstract && (
                      <p className="rounded border border-border/70 bg-muted/25 p-2.5 text-xs leading-relaxed text-muted-foreground">
                        {p.abstract}
                      </p>
                    )}

                    {isConfirmUnlink && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-danger-fill/40 bg-danger-fill/5 px-2.5 py-1.5 text-xs">
                        <span className="text-foreground">Unlink paper from this project?</span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-xs"
                            onClick={() => setConfirmUnlinkId(null)}
                          >
                            Cancel
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            className="h-6 px-2 text-xs"
                            disabled={unlinkPaperM.isPending}
                            onClick={() => unlinkPaperM.mutate(p.id)}
                          >
                            Remove
                          </Button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>
                        {p.venue} {p.year ? `(${p.year})` : ""}
                      </span>
                      {p.doi && (
                        <a
                          href={safeExternalHref(`https://doi.org/${p.doi}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 font-mono text-primary hover:underline"
                        >
                          {p.doi}
                          <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                        </a>
                      )}
                      {p.symlink_path && (
                        <Link
                          to={`/projects/${slug}/files?path=${encodeURIComponent(p.symlink_path)}`}
                          className={factLinkClass}
                        >
                          Open PDF
                        </Link>
                      )}
                    </div>
                  </div>
                );
              })}
              </div>
            )}
            {viewMode === "list" && papersTotal > 0 && (
              <nav
                aria-label="Linked papers pagination"
                className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground"
              >
                <span className="tabular-nums">
                  Showing {papersRangeStart}–{papersRangeEnd} of {papersTotal}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Linked papers per page"
                    value={papersPageSize}
                    onChange={(e) => {
                      setPapersPageSize(Number(e.target.value));
                      setPapersPage(1);
                    }}
                    className="h-7 rounded border border-input bg-background px-1.5 text-xs text-foreground"
                  >
                    <option value={10}>10 / page</option>
                    <option value={15}>15 / page</option>
                    <option value={25}>25 / page</option>
                    <option value={50}>50 / page</option>
                  </select>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={papersPage <= 1}
                    onClick={() => setPapersPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    Prev
                  </Button>
                  <span className="tabular-nums">
                    Page {papersPage} of {papersTotalPages}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={papersPage >= papersTotalPages}
                    onClick={() => setPapersPage((p) => Math.min(papersTotalPages, p + 1))}
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </nav>
            )}
          </CardContent>
        </Card>

        <Card
          onDragOver={(e) => {
            e.preventDefault();
            setPaywallDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setPaywallDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setPaywallDragOver(false);
            const dropped = Array.from(e.dataTransfer.files);
            if (dropped.length > 0) void uploadMultiplePdfs(dropped);
          }}
          className={cn(
            "relative flex flex-col transition-colors",
            (paywallOpenCount > 0 || paywallItems.length > 0) && "lg:col-span-5",
            paywallDragOver && "border-primary bg-primary/5 ring-2 ring-primary/30"
          )}
        >
          {paywallDragOver && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/85 backdrop-blur-[1px]">
              <div className="flex items-center gap-2 text-sm font-semibold text-primary">
                <Upload className="h-4 w-4" aria-hidden="true" />
                Drop PDF(s) to match &amp; store globally
              </div>
            </div>
          )}
          <CardHeader className="space-y-3 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CardTitle className="text-base">Paywalled Paper Queue</CardTitle>
                <span className="text-xs text-muted-foreground tabular-nums">({paywallOpenCount} open)</span>
                <InfoTooltip
                  title="10-Tab Paywall Queue Batch Cap"
                  side="left"
                  content="To keep browser sessions manageable and comply with publisher rules, Open Next 10 opens at most 10 subscription publisher tabs per batch for manual institutional download — zero paywall bypassing. Uploaded PDFs are matched and SHA-256 deduplicated globally."
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                to={`/projects/${slug}/files?dir=literature/pdfs`}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                Open PDFs Folder
              </Link>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!pdfsFsPath}
                title={pdfsFsPath || "Project path loading..."}
                onClick={() => {
                  if (pdfsFsPath) void copyToClipboard(pdfsFsPath, { label: "PDFs folder path" });
                }}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Copy PDFs Path
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={openBatchM.isPending || queuedCount === 0}
                title={queuedCount === 0 ? "No queued papers waiting to open" : `Open up to 10 of ${plural(queuedCount, "queued paper")}`}
                onClick={() => openBatchM.mutate()}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Next 10
              </Button>
              <label className={cn("cursor-pointer", uploadingPdfs && "pointer-events-none opacity-60")}>
                <input
                  type="file"
                  accept=".pdf"
                  multiple
                  className="hidden"
                  disabled={uploadingPdfs}
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void uploadMultiplePdfs(files);
                    e.target.value = "";
                  }}
                />
                <span className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  {uploadingPdfs ? "Uploading..." : "Upload PDFs"}
                </span>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-0.5 rounded-md border border-border bg-muted p-0.5 text-xs">
                {(
                  [
                    { id: "open", label: `Open (${paywallOpenCount})` },
                    { id: "closed", label: `Resolved (${paywallClosedCount})` },
                    { id: "all", label: `All (${paywallAllCount})` },
                  ] as Array<{ id: PaywallStatusFilter; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={paywallStatusFilter === opt.id}
                    onClick={() => {
                      setPaywallStatusFilter(opt.id);
                      setPaywallPage(1);
                    }}
                    className={cn(
                      "rounded px-2 py-1 text-xs font-medium transition-colors tabular-nums",
                      paywallStatusFilter === opt.id
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <Input
                aria-label="Search paywall queue"
                placeholder="Search title or DOI..."
                value={paywallSearch}
                onChange={(e) => setPaywallSearch(e.target.value)}
                className="h-8 min-w-[140px] flex-1 text-xs"
              />
              <select
                aria-label="Sort paywall queue"
                value={paywallSort}
                onChange={(e) => {
                  setPaywallSort(e.target.value as PaywallSortOption);
                  setPaywallPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="priority_asc">Sort: Priority</option>
                <option value="recent">Sort: Newest</option>
                <option value="title_asc">Sort: Title (A–Z)</option>
              </select>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-3">
            {paywallQ.isPending ? (
              <div className="space-y-2" aria-busy="true">
                {Array.from({ length: 3 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-11 w-full" />
                ))}
              </div>
            ) : paywallQ.isError ? (
              <QueryErrorState
                compact
                title="Could not load paywall queue"
                error={paywallQ.error}
                onRetry={() => void paywallQ.refetch()}
              />
            ) : paywallItems.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
                {debouncedPaywallSearch
                  ? "No paywalled papers match your search."
                  : paywallStatusFilter === "open"
                    ? paywallAllCount === 0
                      ? "Queue is empty. High-priority subscription papers appear here for manual institutional download (capped at 10 tabs per batch, zero paywall bypassing). Drop PDFs anywhere on this card to upload."
                      : "No open paywalled papers remaining."
                    : paywallStatusFilter === "closed"
                      ? "No resolved or skipped paywalled papers yet."
                      : "Queue is empty."}
              </p>
            ) : (
              <div className={cn("space-y-2 lg:max-h-[560px] lg:overflow-y-auto pr-1", paywallQ.isPlaceholderData && "opacity-70 transition-opacity")}>
                {paywallItems.map((item) => {
                  const isClosed = item.status === "resolved" || item.status === "skipped";
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-xs",
                        isClosed
                          ? "border-border/70 bg-muted/20 text-muted-foreground"
                          : "border-border bg-background"
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        {safeExternalHref(item.publisher_url) ? (
                          <a
                            href={safeExternalHref(item.publisher_url)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex max-w-full min-w-0 items-center gap-1 font-medium text-foreground hover:text-primary hover:underline"
                          >
                            <span className="truncate">{item.title}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                          </a>
                        ) : (
                          <span className="font-medium text-foreground">{item.title}</span>
                        )}
                        {item.doi && (
                          <a
                            href={safeExternalHref(item.publisher_url) || safeExternalHref(`https://doi.org/${item.doi}`)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="ml-2 font-mono text-xs text-primary hover:underline"
                          >
                            {item.doi}
                          </a>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Status
                          tone={
                            item.status === "resolved"
                              ? "success"
                              : item.status === "opened"
                                ? "warning"
                                : "neutral"
                          }
                          className="capitalize"
                        >
                          {item.status}
                        </Status>
                        {!isClosed ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-6 gap-1 px-2 text-xs"
                              disabled={uploadingPdfs}
                              onClick={() => {
                                setTargetQueueId(item.id);
                                rowUploadRef.current?.click();
                              }}
                            >
                              <Upload className="h-3 w-3" aria-hidden="true" />
                              Add PDF
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-6 gap-1 px-2 text-xs"
                              disabled={resolvePaywallM.isPending}
                              onClick={() => resolvePaywallM.mutate({ queueId: item.id, status: "resolved" })}
                            >
                              <Check className="h-3 w-3" aria-hidden="true" />
                              Resolve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                              disabled={resolvePaywallM.isPending}
                              onClick={() => resolvePaywallM.mutate({ queueId: item.id, status: "skipped" })}
                            >
                              Skip
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 gap-1 px-2 text-xs"
                            disabled={resolvePaywallM.isPending}
                            onClick={() => resolvePaywallM.mutate({ queueId: item.id, status: "queued" })}
                          >
                            <RotateCcw className="h-3 w-3" aria-hidden="true" />
                            Reopen
                          </Button>
                        )}
                        <button
                          type="button"
                          aria-label={`Remove ${item.title} from paywall queue`}
                          title="Remove from queue"
                          disabled={deletePaywallM.isPending}
                          onClick={() => deletePaywallM.mutate(item.id)}
                          className="rounded p-1 text-muted-foreground transition-colors hover:bg-danger-fill/10 hover:text-danger"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {paywallTotal > 0 && (
              <nav
                aria-label="Paywall queue pagination"
                className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground"
              >
                <span className="tabular-nums">
                  Showing {paywallRangeStart}–{paywallRangeEnd} of {paywallTotal}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Paywall items per page"
                    value={paywallPageSize}
                    onChange={(e) => {
                      setPaywallPageSize(Number(e.target.value));
                      setPaywallPage(1);
                    }}
                    className="h-7 rounded border border-input bg-background px-1.5 text-xs text-foreground"
                  >
                    <option value={10}>10 / page</option>
                    <option value={20}>20 / page</option>
                    <option value={50}>50 / page</option>
                  </select>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={paywallPage <= 1}
                    onClick={() => setPaywallPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    Prev
                  </Button>
                  <span className="tabular-nums">
                    Page {paywallPage} of {paywallTotalPages}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={paywallPage >= paywallTotalPages}
                    onClick={() => setPaywallPage((p) => Math.min(paywallTotalPages, p + 1))}
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </nav>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

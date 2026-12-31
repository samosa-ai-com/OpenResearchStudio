import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { FileText } from "lucide-react";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { LoadError, TextButton } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass, Status, Tag } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { formatRelativeTime } from "@/features/clients/utils";
import { cn } from "@/lib/utils";
import { formatBytes, getApiErrorCode, studioApi } from "../studioApi";
import { fullTime } from "./labels";
import type {
  BundleExportResult,
  CompilePdfResult,
  ExportDocxResult,
  SubmissionBundleItem,
  VerifyBundleResult,
} from "./types";

function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}

/** The server names the gate by its key; the page says which one to sign. */
function exportProblem(error: Error): string {
  const gate = /gate_(\d)/.exec(error.message)?.[1];
  return getApiErrorCode(error) === "GATE_REQUIRED" && gate
    ? `Gate ${gate} is not signed yet.`
    : error.message;
}

export function ZipFile({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const [includeAiPub, setIncludeAiPub] = useState(true);
  const [includeReproCode, setIncludeReproCode] = useState(false);
  const [exportError, setExportError] = useState<Error | null>(null);
  const [pdfResult, setPdfResult] = useState<CompilePdfResult | null>(null);
  const [docxResult, setDocxResult] = useState<ExportDocxResult | null>(null);
  const [verifyResults, setVerifyResults] = useState<Record<string, VerifyBundleResult>>({});
  const [showAllBundles, setShowAllBundles] = useState(false);

  const bundlesQ = useQuery({
    queryKey: ["studio", "bundles", slug],
    queryFn: () =>
      studioApi.get<{ bundles: SubmissionBundleItem[] }>(`/projects/${slug}/submission/bundles`),
  });

  const bundleM = useMutation({
    mutationFn: () =>
      studioApi.post<BundleExportResult>(`/projects/${slug}/export-bundle`, {
        include_ai_publication: includeAiPub,
        include_reproducibility_code: includeReproCode,
      }),
    onSuccess: (data) => {
      setExportError(null);
      pushToast("ZIP file ready");
      void qc.invalidateQueries({ queryKey: ["studio", "bundles", slug] });
      const anchor = document.createElement("a");
      anchor.href = data.download_url;
      anchor.download = "";
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    },
    onError: (e: Error) => {
      setExportError(e);
    },
  });

  const compilePdfM = useMutation({
    mutationFn: () =>
      studioApi.post<CompilePdfResult>(`/projects/${slug}/manuscript/compile-pdf`, {
        tex_rel_path: "manuscript/main.tex",
      }),
    onSuccess: (data) => {
      setPdfResult(data);
      if (data.ok) pushToast(`PDF ready: ${data.pdf_rel_path ?? ""}`);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const exportDocxM = useMutation({
    mutationFn: () =>
      studioApi.post<ExportDocxResult>(`/projects/${slug}/manuscript/export-docx`, {
        source_rel_path: "manuscript/main.tex",
      }),
    onSuccess: (data) => {
      setDocxResult(data);
      if (data.ok) pushToast(`Word file ready: ${data.docx_rel_path ?? ""}`);
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const verifyM = useMutation({
    mutationFn: (relPath: string) =>
      studioApi.post<VerifyBundleResult>(`/projects/${slug}/ai-twin/verify-bundle`, {
        rel_path: relPath,
      }),
    onSuccess: (data, relPath) => {
      setVerifyResults((previous) => ({ ...previous, [relPath]: data }));
    },
    onError: (e: Error) => pushToast(e.message, "destructive"),
  });

  const bundles = bundlesQ.data?.bundles ?? [];
  const shownBundles = showAllBundles ? bundles : bundles.slice(0, 3);
  const remainingBundles = bundles.length - shownBundles.length;

  return (
    <section aria-labelledby="zip-title" tabIndex={-1} className="space-y-4 focus:outline-none">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="zip-title" className="text-base font-semibold">
          ZIP file for the journal
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            aria-disabled={bundleM.isPending}
            onClick={() => {
              if (bundleM.isPending) return;
              setExportError(null);
              bundleM.mutate();
            }}
          >
            {bundleM.isPending ? "Making it..." : "Make the ZIP file"}
          </Button>
          <ActionsMenu
            label="Only the manuscript"
            text="Only the manuscript"
            actions={[
              {
                label: "As a PDF",
                Icon: FileText,
                disabled: compilePdfM.isPending,
                onSelect: () => compilePdfM.mutate(),
              },
              {
                label: "As a Word file",
                Icon: FileText,
                disabled: exportDocxM.isPending,
                onSelect: () => exportDocxM.mutate(),
              },
            ]}
          />
        </div>
      </div>

      <Fold title="What goes in" hint="always: manuscript, figures, cover letter">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeAiPub}
              onChange={(e) => setIncludeAiPub(e.target.checked)}
            />
            A version for AI readers
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeReproCode}
              onChange={(e) => setIncludeReproCode(e.target.checked)}
            />
            Scripts, protocol and results
          </label>
        </div>
      </Fold>

      {exportError && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="break-words text-danger">
            The ZIP file was not made. {exportProblem(exportError)}
          </span>
          {getApiErrorCode(exportError) === "GATE_REQUIRED" && (
            <Link
              to={`/projects/${slug}/pipeline`}
              className={cn(factLinkClass, "text-sm text-foreground")}
            >
              Open the gates
            </Link>
          )}
        </div>
      )}

      {(compilePdfM.isPending || exportDocxM.isPending) && (
        <p role="status" className="text-sm text-muted-foreground">
          {compilePdfM.isPending ? "Making the PDF..." : "Making the Word file..."}
        </p>
      )}

      {pdfResult && !pdfResult.ok && (
        <div className="space-y-2">
          <p className="text-sm text-foreground">The PDF could not be built.</p>
          {pdfResult.log_excerpt && (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
              {pdfResult.log_excerpt}
            </pre>
          )}
        </div>
      )}
      {pdfResult?.ok && pdfResult.pdf_rel_path && (
        <Link
          to={`/projects/${slug}/files?path=${encodeURIComponent(pdfResult.pdf_rel_path)}`}
          className={cn(factLinkClass, "break-words text-sm text-foreground")}
        >
          Open {fileName(pdfResult.pdf_rel_path)}
        </Link>
      )}
      {docxResult && !docxResult.ok && (
        <p className="text-sm text-foreground">The Word file could not be made.</p>
      )}
      {docxResult?.ok && docxResult.docx_rel_path && (
        <Link
          to={`/projects/${slug}/files?path=${encodeURIComponent(docxResult.docx_rel_path)}`}
          className={cn(factLinkClass, "break-words text-sm text-foreground")}
        >
          Open {fileName(docxResult.docx_rel_path)}
        </Link>
      )}

      {bundlesQ.isPending ? (
        <Skeleton className="h-12 w-full" />
      ) : bundlesQ.isError ? (
        <LoadError
          what="the earlier ZIP files"
          error={bundlesQ.error}
          onRetry={() => void bundlesQ.refetch()}
        />
      ) : bundles.length > 0 ? (
        <div className="space-y-2">
          <ul
            aria-label="Earlier ZIP files"
            className="divide-y divide-border border-y border-border"
          >
            {shownBundles.map((bundle) => {
              const result = verifyResults[bundle.rel_path];
              return (
                <li key={bundle.rel_path} className="space-y-1.5 py-3">
                  <p className="break-all font-mono text-sm font-medium text-foreground">
                    {bundle.filename}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Tag>{formatBytes(bundle.size_bytes)}</Tag>
                    <Tag title={fullTime(bundle.modified_at)}>
                      {formatRelativeTime(bundle.modified_at)}
                    </Tag>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <a
                      href={bundle.download_url}
                      download
                      aria-label={`Download ${bundle.filename}`}
                      className={cn(factLinkClass, "text-sm text-foreground")}
                    >
                      Download
                    </a>
                    <TextButton
                      aria-label={`Check ${bundle.filename}`}
                      disabled={verifyM.isPending && verifyM.variables === bundle.rel_path}
                      onClick={() => verifyM.mutate(bundle.rel_path)}
                    >
                      Check
                    </TextButton>
                  </div>
                  {result && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Status tone={result.ok ? "success" : "danger"}>
                        {result.ok ? "Complete and unchanged" : "Changed or incomplete"}
                      </Status>
                      {result.ok && (
                        <Tag>{result.signature_verified ? "Signed" : "Not signed"}</Tag>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {remainingBundles > 0 && (
            <TextButton onClick={() => setShowAllBundles(true)}>
              Show {remainingBundles} more
            </TextButton>
          )}
        </div>
      ) : null}
    </section>
  );
}

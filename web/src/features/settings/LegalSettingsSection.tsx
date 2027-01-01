import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { RichMarkdownViewer } from "@/features/studio/files/RichMarkdownViewer";
import { studioApi } from "@/features/studio/studioApi";
import { cn } from "@/lib/utils";
import type { LegalBundleResponse } from "./legalTypes";

function formatAcceptanceDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function LegalSettingsSection() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [companyOpen, setCompanyOpen] = useState(false);

  const legalQuery = useQuery({
    queryKey: ["studio", "legal"],
    queryFn: () => studioApi.get<LegalBundleResponse>("/legal"),
  });

  const data = legalQuery.data;
  const docs = data?.documents ?? [];
  const requestedDoc = searchParams.get("doc");
  const activeDoc =
    docs.find((d) => d.id === requestedDoc) ?? docs[0] ?? null;

  const selectDoc = (docId: string) => {
    const sp = new URLSearchParams(searchParams);
    sp.set("tab", "legal");
    if (docId === "terms") sp.delete("doc");
    else sp.set("doc", docId);
    setSearchParams(sp, { replace: true });
  };

  async function handleCopy() {
    if (!activeDoc) return;
    try {
      await navigator.clipboard.writeText(activeDoc.content);
      setCopiedId(activeDoc.id);
      pushToast(`Copied ${activeDoc.title} to clipboard.`);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === activeDoc.id ? null : prev));
      }, 1800);
    } catch {
      pushToast("Could not access clipboard. Select the text below to copy manually.", "destructive");
    }
  }

  if (legalQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-36 w-full rounded-xl" />
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    );
  }

  if (legalQuery.isError || !data) {
    return (
      <QueryErrorState
        title="Could not load legal documents"
        error={legalQuery.error}
        onRetry={() => void legalQuery.refetch()}
      />
    );
  }

  const acceptedLabel = formatAcceptanceDate(data.accepted_at);

  return (
    <div className="space-y-4" data-testid="legal-settings-section">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground">
                <Scale className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <CardTitle className="text-base">
                  Legal, Terms &amp; Research Responsibility
                </CardTitle>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Review OpenResearchStudio&apos;s Terms of Service, Research Integrity &amp; AI
                  Disclaimer, Privacy Policy, and open-source notices.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {data.terms_accepted ? (
                <Status tone="success" data-testid="legal-acceptance-badge">
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  <span>
                    Accepted · v{data.accepted_version || data.policy_version}
                    {acceptedLabel ? ` (${acceptedLabel})` : ""}
                  </span>
                </Status>
              ) : (
                <Status tone="warning" data-testid="legal-acceptance-badge">
                  Pending acceptance · v{data.policy_version}
                </Status>
              )}
              <Link
                to="/settings?tab=privacy"
                className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-transparent px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Privacy &amp; Telemetry</span>
              </Link>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="rounded-lg border border-border bg-muted/20 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                <strong className="text-foreground">{data.publisher}</strong>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{data.license}</span>
                <span aria-hidden="true">·</span>
                <span>Effective {data.effective_date_display}</span>
                <span aria-hidden="true">·</span>
                <a
                  href={`mailto:${data.contact_email}`}
                  className="font-medium text-primary hover:underline"
                >
                  {data.contact_email}
                </a>
              </div>
              <button
                type="button"
                aria-expanded={companyOpen}
                onClick={() => setCompanyOpen((v) => !v)}
                className="font-medium text-muted-foreground hover:text-foreground"
              >
                {companyOpen ? "▾ Hide details" : "▸ Company details"}
              </button>
            </div>
            {companyOpen && (
              <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 border-t border-border pt-3 sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">Website</dt>
                  <dd>
                    <a
                      href={data.website}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                    >
                      <span>{data.website.replace(/^https?:\/\//, "")}</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Registered Office</dt>
                  <dd className="text-foreground">{data.registered_office}</dd>
                </div>
              </dl>
            )}
          </div>
        </CardContent>
      </Card>

      {activeDoc && (
        <Card>
          <CardHeader className="space-y-3 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Legal documents"
                className="flex flex-wrap gap-1.5"
              >
                {docs.map((doc) => {
                  const selected = doc.id === activeDoc.id;
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      data-testid={`legal-doc-tab-${doc.id}`}
                      onClick={() => selectDoc(doc.id)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selected
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                      )}
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{doc.short_title}</span>
                    </button>
                  );
                })}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => void handleCopy()}
              >
                {copiedId === activeDoc.id ? (
                  <Check className="h-3.5 w-3.5 text-status-healthy" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedId === activeDoc.id ? "Copied" : "Copy Markdown"}</span>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{activeDoc.summary}</p>
          </CardHeader>
          <CardContent className="pt-0">
            <div
              data-testid={`legal-doc-content-${activeDoc.id}`}
              className="max-h-[60vh] overflow-y-auto rounded-lg border border-border bg-background p-5"
            >
              <RichMarkdownViewer content={activeDoc.content} />
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  RefreshCw,
  Wrench,
  XCircle,
} from "lucide-react";
import { AgentPromptButton } from "@/components/ui/AgentPromptButton";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { studioApi } from "@/features/studio/studioApi";
import { copyToClipboard } from "@/lib/clipboard";

export interface DoctorCheckDTO {
  name: string;
  status: "ok" | "warn" | "fail";
  message: string;
  details: Record<string, unknown>;
}

export interface ResearchToolStatusDTO {
  tool: string;
  label: string;
  installed: boolean;
  path: string | null;
  needed_for: string;
  install_command: string;
}

export interface StudioDoctorResponseDTO {
  version: string;
  platform: string;
  status: "ok" | "warn" | "fail";
  checks: DoctorCheckDTO[];
  research_tools: ResearchToolStatusDTO[];
}

const CHECK_LABELS: Record<string, string> = {
  python: "Python Runtime",
  uv: "uv Package Manager",
  git: "Git (Workspace Versioning)",
  node_npx: "Node.js / npx (Optional MCPs)",
  bundled_assets: "Bundled Packs, Skills & UI",
  vault: "Secrets Vault",
  database: "SQLite Database & Migrations",
};

interface Step3SystemReadinessProps {
  onBack: () => void;
  onNext: () => void;
}

export function Step3SystemReadiness({
  onBack,
  onNext,
}: Step3SystemReadinessProps) {
  const [data, setData] = useState<StudioDoctorResponseDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showPassingChecks, setShowPassingChecks] = useState(false);

  const loadDoctor = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await studioApi.get<StudioDoctorResponseDTO>("/doctor");
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not run system readiness check."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDoctor();
  }, [loadDoctor]);

  const coreChecks = (data?.checks ?? []).filter(
    (c) => c.name !== "research_tools" && c.name !== "port_bind"
  );
  const researchTools = data?.research_tools ?? [];
  const missingTools = researchTools.filter((t) => !t.installed);

  const installMissingPrompt = [
    "Help me install the missing optional research tools reported by OpenResearchStudio's System Readiness check:",
    ...missingTools.map(
      (t) => `- **${t.label}** (needed for ${t.needed_for}): \`${t.install_command}\``
    ),
    "Ask for my confirmation before running any package-manager install commands, then verify each tool is available on PATH.",
  ].join("\n");

  return (
    <Card>
      <CardHeader className="border-b border-border/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-lg">
              Step 3 — System Readiness
            </CardTitle>
            <CardDescription className="mt-1">
              Live check of your OpenResearchStudio host environment and optional
              document/PDF tools. Missing optional tools never block starting a project.
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => void loadDoctor()}
          >
            <RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
            Re-check
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-6 pt-5">
        {loading && !data ? (
          <div className="space-y-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : error ? (
          <div className="space-y-3 rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
            <p>{error}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void loadDoctor()}>
              Retry
            </Button>
          </div>
        ) : (
          <>
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Optional Research Tools
                </h4>
                {missingTools.length > 0 && (
                  <AgentPromptButton
                    prompt={installMissingPrompt}
                    label="Ask Agent to Install Missing Tools"
                    size="xs"
                    variant="secondary"
                    testId="ask-agent-install-tools"
                  />
                )}
              </div>

              <div className="grid gap-2.5">
                {researchTools.map((tool) => (
                  <div
                    key={tool.label}
                    className="space-y-2 rounded-lg border border-border bg-card p-3.5"
                    data-testid={`tool-status-${tool.tool}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Wrench className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm font-medium">{tool.label}</span>
                        <span className="text-xs text-muted-foreground">
                          — {tool.needed_for}
                        </span>
                      </div>
                      <Status tone={tool.installed ? "success" : "neutral"}>
                        {tool.installed ? "Ready" : "Optional — Not Installed"}
                      </Status>
                    </div>

                    {!tool.installed && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
                        <code className="break-all font-mono text-xs text-foreground">
                          {tool.install_command}
                        </code>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            copyToClipboard(tool.install_command, {
                              label: `${tool.label} install command`,
                            })
                          }
                        >
                          <Copy className="h-3.5 w-3.5" />
                          Copy
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {(() => {
              const allCoreOk = coreChecks.length > 0 && coreChecks.every((c) => c.status === "ok");
              const expanded = !allCoreOk || showPassingChecks;
              return (
            <div className="space-y-2.5 border-t border-border/60 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {allCoreOk ? (
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setShowPassingChecks((v) => !v)}
                    className="inline-flex items-center gap-2 rounded-md border border-success-fill/35 bg-success-fill/10 px-3 py-1.5 text-xs font-medium text-success transition-colors hover:bg-success-fill/15"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>All {coreChecks.length} core runtime checks passed</span>
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span className="text-[11px] opacity-80">
                      {expanded ? "Hide details" : "Show details"}
                    </span>
                  </button>
                ) : (
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Core Runtime Checks
                  </h4>
                )}
                {data && (
                  <Tag className="font-mono">
                    v{data.version} · {data.platform}
                  </Tag>
                )}
              </div>

              {expanded && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {coreChecks.map((check) => {
                  const Icon =
                    check.status === "ok"
                      ? CheckCircle2
                      : check.status === "warn"
                        ? AlertTriangle
                        : XCircle;
                  const iconColor =
                    check.status === "ok"
                      ? "text-status-healthy"
                      : check.status === "warn"
                        ? "text-status-degraded"
                        : "text-destructive";
                  return (
                    <div
                      key={check.name}
                      className="flex items-start gap-2.5 rounded-md border border-border bg-muted/20 p-3 text-xs"
                    >
                      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} />
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-medium text-foreground">
                          {CHECK_LABELS[check.name] ?? check.name}
                        </div>
                        <div className="break-words text-muted-foreground">
                          {check.message}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              )}
            </div>
              );
            })()}
          </>
        )}

        <div className="flex items-center justify-between border-t border-border/60 pt-4">
          <Button type="button" variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button
            type="button"
            onClick={onNext}
            data-testid="step3-continue-btn"
          >
            Continue: Network &amp; Tools
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

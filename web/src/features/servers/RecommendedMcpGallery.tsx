import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Loader2,
  Search,
  Settings2,
  Sparkles,
  Zap,
} from "lucide-react";
import { Status, Tag } from "@/components/ui/status";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { QueryErrorState } from "@/components/ui/QueryErrorState";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { StartupMode, UpstreamTransport } from "./utils";

export interface McpPresetDTO {
  id: string;
  slug: string;
  display_name: string;
  description: string;
  category: "data" | "literature" | "biomedical" | "web_code" | string;
  transport: UpstreamTransport;
  command: string | null;
  args: string[];
  url: string | null;
  env_refs: Record<string, string>;
  headers_refs: Record<string, string>;
  required_secrets: Array<{
    name: string;
    env_key: string;
    description: string;
    placeholder: string;
    configured?: boolean;
  }>;
  missing_secrets?: string[];
  essential: boolean;
  requires_api_key: boolean;
  needs_path_config: boolean;
  startup_mode: StartupMode;
  recommended_roles: string[];
  tags: string[];
  supported_platforms?: string[];
  host_locality_notice: string | null;
  docs_url: string | null;
  installed: boolean;
  server_id: string | null;
  enabled: boolean;
  runtime_ready: boolean;
  runtime_detail: string;
}

const CATEGORIES = [
  { id: "all", label: "All" },
  { id: "essential", label: "Essential" },
  { id: "data", label: "Data" },
  { id: "biomedical", label: "Biomedical" },
  { id: "literature", label: "Literature" },
  { id: "web_code", label: "Web & Code" },
] as const;

const PRESETS_PAGE_SIZE = 6;

const STATUS_FILTERS = [
  { id: "all", label: "All statuses" },
  { id: "not_installed", label: "Not Installed" },
  { id: "connected", label: "Connected" },
  { id: "needs_setup", label: "Needs Setup" },
] as const;

type PresetStatusFilter = (typeof STATUS_FILTERS)[number]["id"];

interface RecommendedMcpGalleryProps {
  initialCategory?: string;
  onConfigurePreset: (preset: McpPresetDTO) => void;
}

export function RecommendedMcpGallery({
  initialCategory = "all",
  onConfigurePreset,
}: RecommendedMcpGalleryProps) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(initialCategory !== "all");
  const autoOpenInitRef = useRef(false);
  const [category, setCategory] = useState(
    CATEGORIES.some((c) => c.id === initialCategory) ? initialCategory : "all"
  );
  const [statusFilter, setStatusFilter] = useState<PresetStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [installingId, setInstallingId] = useState<string | null>(null);

  const presetsQuery = useQuery({
    queryKey: ["mcp-presets"],
    queryFn: () =>
      api.get<{ presets: McpPresetDTO[]; total: number }>(
        "/api/v1/studio/mcp-presets"
      ),
    retry: false,
  });

  const installOneM = useMutation({
    mutationFn: async (preset: McpPresetDTO) => {
      setInstallingId(preset.id);
      return api.post<{
        server: { display_name: string; slug: string };
        granted_roles: string[];
        already_installed: boolean;
        runtime_warning: string | null;
      }>(`/api/v1/studio/mcp-presets/${preset.id}/install`, {});
    },
    onSuccess: (res) => {
      const roles = res.granted_roles.join(", ");
      if (res.already_installed) {
        pushToast(`${res.server.display_name} already connected (RBAC ensured)`);
      } else {
        pushToast(
          `Connected ${res.server.display_name}${roles ? ` · granted to ${roles}` : ""}`
        );
      }
      if (res.runtime_warning) {
        pushToast(`Warning: ${res.runtime_warning}`, "destructive");
      }
      void qc.invalidateQueries({ queryKey: ["servers"] });
      void qc.invalidateQueries({ queryKey: ["mcp-presets"] });
      void qc.invalidateQueries({ queryKey: ["tools"] });
    },
    onError: (err: Error) => {
      pushToast(`Install failed: ${err.message}`, "destructive");
    },
    onSettled: () => setInstallingId(null),
  });

  const installEssentialsM = useMutation({
    mutationFn: () =>
      api.post<{ total: number }>(
        "/api/v1/studio/mcp-presets/install-essentials",
        {}
      ),
    onSuccess: (res) => {
      pushToast(`Ensured ${res.total} essential research & data MCP servers`);
      void qc.invalidateQueries({ queryKey: ["servers"] });
      void qc.invalidateQueries({ queryKey: ["mcp-presets"] });
      void qc.invalidateQueries({ queryKey: ["tools"] });
    },
    onError: (err: Error) => {
      pushToast(`Failed to install essentials: ${err.message}`, "destructive");
    },
  });

  const allPresets = useMemo(
    () => presetsQuery.data?.presets ?? [],
    [presetsQuery.data?.presets]
  );

  // Default collapsed once loaded when all runtime-ready essentials are already installed.
  useEffect(() => {
    if (autoOpenInitRef.current || !presetsQuery.data) return;
    autoOpenInitRef.current = true;
    if (initialCategory !== "all") {
      setOpen(true);
      return;
    }
    const missingReadyEssentials = allPresets.some(
      (p) => p.essential && !p.installed && p.runtime_ready
    );
    setOpen(missingReadyEssentials);
  }, [presetsQuery.data, allPresets, initialCategory]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allPresets.filter((p) => {
      if (category === "essential" && !p.essential) return false;
      if (category !== "all" && category !== "essential" && p.category !== category) {
        return false;
      }
      if (statusFilter === "connected" && !(p.installed && p.enabled)) return false;
      if (statusFilter === "not_installed" && p.installed) return false;
      if (
        statusFilter === "needs_setup" &&
        !((p.requires_api_key || p.needs_path_config || !p.runtime_ready) && !p.installed)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        p.display_name.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [allPresets, category, statusFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PRESETS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice(
    (safePage - 1) * PRESETS_PAGE_SIZE,
    safePage * PRESETS_PAGE_SIZE
  );

  if (presetsQuery.isError) {
    return (
      <QueryErrorState
        compact
        title="Could not load recommended MCP presets"
        error={presetsQuery.error}
        onRetry={() => void presetsQuery.refetch()}
      />
    );
  }
  if (!presetsQuery.isLoading && !presetsQuery.data) {
    return null;
  }

  const missingEssentials = allPresets.filter(
    (p) => p.essential && !p.installed && p.runtime_ready
  );

  return (
    <Card data-testid="recommended-mcp-gallery">
      <CardHeader className="py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              className="flex items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
              <CardTitle className="text-sm font-semibold">
                Recommended Research &amp; Data MCPs
              </CardTitle>
              <Tag className="font-mono">
                {allPresets.filter((p) => p.installed).length}/{allPresets.length} connected
              </Tag>
              {open ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              )}
            </button>
            <InfoTooltip
              title="One-Click Research & Data Connectors"
              content="Essential zero-key MCPs use on-demand startup so they do not slow boot. Clicking Install registers the server AND automatically grants least-privilege access to Lead Researcher and Data Curator (never Reviewer)."
            />
          </div>

          {missingEssentials.length > 0 && (
            <Button
              type="button"
              size="sm"
              onClick={() => installEssentialsM.mutate()}
              disabled={installEssentialsM.isPending}
              className="gap-1.5"
              data-testid="install-essentials-btn"
            >
              {installEssentialsM.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              Install All Essential MCPs ({missingEssentials.length})
            </Button>
          )}
        </div>
      </CardHeader>

      {open && (
        <CardContent className="space-y-3 border-t border-border/70 pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setCategory(cat.id);
                    setPage(1);
                  }}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                    category === cat.id
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search presets..."
                  aria-label="Search MCP presets"
                  className="h-8 w-44 rounded-md border border-input bg-background pl-8 pr-2.5 text-xs outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <select
                aria-label="Filter presets by status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as PresetStatusFilter);
                  setPage(1);
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
              >
                {STATUS_FILTERS.map((sf) => (
                  <option key={sf.id} value={sf.id}>
                    {sf.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {presetsQuery.isLoading ? (
            <p className="py-4 text-xs text-muted-foreground">
              Loading recommended research MCP catalog...
            </p>
          ) : pageItems.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
              No presets match your current filter.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {pageItems.map((preset) => {
                const needsConfig =
                  preset.requires_api_key || preset.needs_path_config;
                const isInstalling = installingId === preset.id;

                return (
                  <div
                    key={preset.id}
                    className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-card p-3.5 transition-colors hover:border-primary/40"
                    data-testid={`mcp-preset-${preset.id}`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="min-w-0 break-words text-sm font-semibold text-foreground">
                              {preset.display_name}
                            </span>
                            {preset.docs_url && (
                              <a
                                href={preset.docs_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-muted-foreground hover:text-primary"
                                aria-label={`Docs for ${preset.display_name}`}
                              >
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                          <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                            {preset.category.replace("_", " ")}
                          </span>
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {preset.essential && (
                              <Tag>
                                Essential
                              </Tag>
                            )}
                            {preset.tags.includes("experimental") && (
                              <Tag>
                                Experimental
                              </Tag>
                            )}
                            {preset.requires_api_key ? (
                              <Tag>
                                <KeyRound className="h-2.5 w-2.5" />
                                Needs an API key
                              </Tag>
                            ) : preset.needs_path_config ? (
                              <Tag>Needs a path</Tag>
                            ) : (
                              <Tag>No key needed</Tag>
                            )}
                          </div>
                        </div>

                        <Status tone={preset.runtime_ready ? "success" : "warning"} className="shrink-0">
                          {preset.runtime_detail}
                        </Status>
                      </div>

                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {preset.description}
                      </p>

                      <div className="text-[11px] text-muted-foreground">
                        Granted to:{" "}
                        <span className="text-foreground">
                          {preset.recommended_roles
                            .map((r) =>
                              r === "lead-researcher"
                                ? "Lead Researcher"
                                : r === "data-curator"
                                  ? "Data Curator"
                                  : r === "reviewer"
                                    ? "Independent Reviewer"
                                    : r === "advisory-qa"
                                      ? "Advisory Q&A"
                                      : r
                            )
                            .join(", ")}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      {preset.installed ? (
                        <Status tone={preset.enabled ? "success" : "neutral"}>
                          <CheckCircle2 className="h-3 w-3" />
                          {preset.enabled ? "Connected" : "Installed (Disabled)"}
                        </Status>
                      ) : needsConfig ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onConfigurePreset(preset)}
                          className="h-7 gap-1 px-2.5 text-xs"
                        >
                          <Settings2 className="h-3 w-3" />
                          Configure &amp; Add
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          disabled={isInstalling || !preset.runtime_ready}
                          onClick={() => installOneM.mutate(preset)}
                          className="h-7 gap-1 px-2.5 text-xs"
                        >
                          {isInstalling ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Zap className="h-3 w-3" />
                          )}
                          Install &amp; Connect
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
              </div>

              {filtered.length > PRESETS_PAGE_SIZE && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                  <span className="tabular-nums">
                    Showing {(safePage - 1) * PRESETS_PAGE_SIZE + 1}–
                    {Math.min(safePage * PRESETS_PAGE_SIZE, filtered.length)} of{" "}
                    {filtered.length} presets
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 px-2 text-xs"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Prev
                    </Button>
                    <span className="px-1 font-mono tabular-nums">
                      {safePage}/{totalPages}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 px-2 text-xs"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}

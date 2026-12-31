import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Loader2,
  Settings2,
  Sparkles,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  }>;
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

interface RecommendedMcpGalleryProps {
  initialCategory?: string;
  onConfigurePreset: (preset: McpPresetDTO) => void;
}

export function RecommendedMcpGallery({
  initialCategory = "all",
  onConfigurePreset,
}: RecommendedMcpGalleryProps) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(true);
  const [category, setCategory] = useState(
    CATEGORIES.some((c) => c.id === initialCategory) ? initialCategory : "all"
  );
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
      pushToast(`Ensured ${res.total} essential research & data MCP server(s)`);
      void qc.invalidateQueries({ queryKey: ["servers"] });
      void qc.invalidateQueries({ queryKey: ["mcp-presets"] });
    },
    onError: (err: Error) => {
      pushToast(`Failed to install essentials: ${err.message}`, "destructive");
    },
  });

  if (presetsQuery.isError || (!presetsQuery.isLoading && !presetsQuery.data)) {
    return null;
  }

  const allPresets = presetsQuery.data?.presets ?? [];
  const filtered = allPresets.filter((p) => {
    if (category === "all") return true;
    if (category === "essential") return p.essential;
    return p.category === category;
  });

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
              <Badge variant="outline" className="font-mono text-[10px]">
                {allPresets.filter((p) => p.installed).length}/{allPresets.length} connected
              </Badge>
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
        <CardContent className="space-y-3.5 border-t border-border/70 pt-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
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

          {presetsQuery.isLoading ? (
            <p className="py-4 text-xs text-muted-foreground">
              Loading recommended research MCP catalog...
            </p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {filtered.map((preset) => {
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
                            <span className="truncate text-sm font-semibold text-foreground">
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
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px] capitalize">
                              {preset.category.replace("_", " ")}
                            </Badge>
                            {preset.essential && (
                              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                                Essential
                              </Badge>
                            )}
                            {preset.tags.includes("experimental") && (
                              <Badge variant="degraded" className="px-1.5 py-0 text-[10px]">
                                Experimental
                              </Badge>
                            )}
                            {preset.requires_api_key ? (
                              <Badge variant="degraded" className="gap-0.5 px-1.5 py-0 text-[10px]">
                                <KeyRound className="h-2.5 w-2.5" />
                                API Key
                              </Badge>
                            ) : preset.needs_path_config ? (
                              <Badge variant="degraded" className="px-1.5 py-0 text-[10px]">
                                Path Config
                              </Badge>
                            ) : (
                              <Badge variant="healthy" className="px-1.5 py-0 text-[10px]">
                                Zero-Key
                              </Badge>
                            )}
                          </div>
                        </div>

                        <span
                          className={cn(
                            "shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]",
                            preset.runtime_ready
                              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                              : "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                          )}
                        >
                          {preset.runtime_detail}
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {preset.description}
                      </p>

                      <div className="text-[11px] text-muted-foreground">
                        Roles:{" "}
                        <span className="font-mono text-foreground">
                          {preset.recommended_roles.join(", ")}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      {preset.installed ? (
                        <Badge
                          variant={preset.enabled ? "healthy" : "secondary"}
                          className="gap-1 px-2 py-0.5 text-[11px]"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {preset.enabled ? "Connected" : "Installed (Disabled)"}
                        </Badge>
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
          )}
        </CardContent>
      )}
    </Card>
  );
}

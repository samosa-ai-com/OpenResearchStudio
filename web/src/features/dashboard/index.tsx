import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  HardDrive,
  RefreshCw,
  Server,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SectionErrorBoundary } from "@/components/ui/RouteErrorBoundary";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiClientError, api, type ApiSchemas } from "@/lib/api";
import { useSseEvent } from "@/lib/sse";
import { AttentionQueue } from "./AttentionQueue";
import { HostResources } from "./HostResources";
import { RecentCallsFeed } from "./RecentCallsFeed";
import { Sparkline } from "./Sparkline";
import { TopologyRibbon } from "./TopologyRibbon";

type OverviewResponseDTO = ApiSchemas["OverviewResponseDTO"];

const DEFAULT_ADR004_NOTICE =
  "Filesystem-type MCP servers operate on the gateway host's local files — not each connected client's machine (ADR-004). Remote HTTP/API upstreams are unaffected.";

function formatMetric(value: number | undefined | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString()
    : "—";
}

export function DashboardPage() {
  const queryClient = useQueryClient();
  const [localityOpen, setLocalityOpen] = useState(false);

  const overviewQuery = useQuery({
    queryKey: ["overview"],
    queryFn: () => api.get<OverviewResponseDTO>("/api/v1/overview"),
    refetchInterval: 30_000,
    retry: (failureCount, err) => {
      if (err instanceof ApiClientError && err.isUnauthenticated) {
        return false;
      }
      return failureCount < 1;
    },
  });

  useEffect(() => {
    if (
      overviewQuery.error instanceof ApiClientError &&
      overviewQuery.error.isUnauthenticated
    ) {
      window.dispatchEvent(new CustomEvent("ors:unauthenticated"));
    }
  }, [overviewQuery.error]);

  const invalidateOverview = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["overview"] });
  }, [queryClient]);

  useSseEvent("server.health", invalidateOverview);
  useSseEvent("client.connected", invalidateOverview);
  useSseEvent("policy.changed", invalidateOverview);

  if (overviewQuery.isPending) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Loading dashboard">
        <div className="flex items-center justify-between">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-9 w-24" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
        <Skeleton className="h-56 w-full" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-52 w-full" />
        </div>
      </div>
    );
  }

  if (overviewQuery.isError || !overviewQuery.data) {
    const errMsg =
      overviewQuery.error instanceof ApiClientError
        ? overviewQuery.error.message
        : "Failed to load gateway overview.";
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive">
              <AlertCircle className="h-5 w-5" />
              <span>Unable to load overview</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-sm text-muted-foreground">{errMsg}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void overviewQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry</span>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const data = overviewQuery.data;
  const kpis = data.kpis;
  const errorRatePct =
    typeof kpis?.error_rate_24h === "number" && Number.isFinite(kpis.error_rate_24h)
      ? `${(kpis.error_rate_24h * 100).toFixed(1)}%`
      : "—";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Gateway Status</h1>
          <p className="text-sm text-muted-foreground">
            Live MCP server health, agent access map, and recent gateway activity
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void overviewQuery.refetch()}
          disabled={overviewQuery.isFetching}
        >
          <RefreshCw
            className={overviewQuery.isFetching ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"}
          />
          <span>Refresh</span>
        </Button>
      </div>

      {/* Compact Host-Local Filesystem Scope strip (expandable for full ADR-004 detail) */}
      <div
        role="note"
        aria-label="Gateway host filesystem locality notice"
        className="rounded-lg border border-border bg-muted/20 px-3.5 py-2 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-muted-foreground">
            <HardDrive className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span>
              <strong className="text-foreground">Host-local filesystem scope</strong> — local MCP tools access files on the host machine running OpenResearchStudio.
            </span>
          </div>
          <button
            type="button"
            aria-expanded={localityOpen}
            onClick={() => setLocalityOpen((v) => !v)}
            className="font-medium text-primary hover:underline"
          >
            {localityOpen ? "▾ Hide details" : "▸ Details (ADR-004)"}
          </button>
        </div>
        {localityOpen && (
          <p className="mt-2 border-t border-border pt-2 text-muted-foreground">
            {data.host_locality_notice?.trim() || DEFAULT_ADR004_NOTICE}
          </p>
        )}
      </div>

      {/* KPI Strip */}
      <section aria-label="Key metrics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Connected MCP Servers
            </CardTitle>
            <Server className="h-4 w-4 text-status-healthy" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold tabular-nums">
              {formatMetric(kpis?.upstreams_healthy)}
              <span className="text-base font-normal text-muted-foreground">
                {" / "}
                {formatMetric(kpis?.upstreams_total)}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {formatMetric(kpis?.upstreams_enabled)} enabled
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Active Connections
            </CardTitle>
            <Zap className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold tabular-nums">
              {formatMetric(kpis?.active_sessions)}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Live MCP server connections
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Devices &amp; Agents
            </CardTitle>
            <ShieldCheck className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold tabular-nums">
              {formatMetric(kpis?.machines_total)}
              <span className="text-base font-normal text-muted-foreground">
                {" / "}
                {formatMetric(kpis?.agents_total)}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Registered machines / agents
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              24h Tool Calls
            </CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-2xl font-semibold tabular-nums">
                {formatMetric(kpis?.calls_24h)}
              </div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {formatMetric(kpis?.errors_24h)} err ({errorRatePct})
              </div>
            </div>
            <SectionErrorBoundary title="Could not render activity chart">
              <Sparkline buckets={data.sparkline_24h ?? []} />
            </SectionErrorBoundary>
          </CardContent>
        </Card>
      </section>

      {/* Interactive Topology Ribbon */}
      <TopologyRibbon topology={data.topology ?? { machines: [], servers: [], edges: [] }} />

      {/* Attention Queue + Live Recent Tool Calls */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <AttentionQueue
          items={data.attention_queue ?? []}
          servers={data.topology?.servers ?? []}
        />
        <RecentCallsFeed initialCalls={data.recent_calls ?? []} />
      </div>

      <HostResources />
    </div>
  );
}

export default DashboardPage;
